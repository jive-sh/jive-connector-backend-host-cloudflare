import { Effect, Result } from "effect";
import { open, seal } from "jive-abstract-connector";
import { v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { action, internalAction, internalMutation, internalQuery, env, type ActionCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { boundDeployment, jobIdentity } from "./pilotShape";
import { isCompletion } from "../job-identity";
import { issueSkillSyncDeployment, skillSyncDeployment as pilot } from "../skill-sync-deployment";
import { readDeploymentAudit, revokeDeployment } from "../deployment-audit";
import { refreshCloudflare, resolveDeployment } from "./connector";
import { tokenOf } from "./cloudflare/signIn";

const lifetime = 5 * 60_000;
const organization = "jive-sh";
const caller = { organization, holder: `repository:${pilot.repositoryId}` };
const refusal = (reason: string) => ({ status: "refused" as const, reason });
const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
const findRef = makeFunctionReference<"query", { receiptHash: string }, Doc<"deploymentReceipts"> | null>("pilot:find");
const byIdRef = makeFunctionReference<"query", { id: Id<"deploymentReceipts"> }, Doc<"deploymentReceipts"> | null>("pilot:byId");
const cleanupRef = makeFunctionReference<"action", { id: Id<"deploymentReceipts"> }>("pilot:cleanup");
const updateRef = makeFunctionReference<"mutation", { id: Id<"deploymentReceipts">; revokedAt?: number; audit?: string; flags?: string[] }>("pilot:update");

type Sealed = { organization: string; sealed: string; keyVersion: number; expiresAt: number | null };
async function opened(stored: Sealed) {
  const value = await open(env.CONNECTION_KEY, stored, JSON.stringify([stored.organization, "cloudflare"]));
  return typeof value === "string" ? null : tokenOf(value.plaintext);
}

async function authorizedFor(ctx: ActionCtx, connection: string) {
  return ctx.runQuery(makeFunctionReference<"query", Record<string, unknown>,
    { status: "allowed"; connection: Sealed; immutableIds: string[] | null } | { status: "refused" }>("connection:authorized"),
    { connection, caller, grant: pilot.grant, names: "resource", reach: pilot.grant.instance });
}

async function renew(ctx: ActionCtx, connection: string, stored: Sealed) {
  const { sealed } = stored;
  const mine = await ctx.runMutation(makeFunctionReference<"mutation">("connection:beginRefresh"), { connection, sealed, now: Date.now() });
  if (mine !== "mine") return false;
  try {
    const binding = JSON.stringify([stored.organization, "cloudflare"]);
    const value = await open(env.CONNECTION_KEY, stored, binding);
    if (typeof value === "string") return false;
    const result = await Effect.runPromise(Effect.result(refreshCloudflare({ blob: value.plaintext })));
    if (Result.isFailure(result)) return false;
    const refreshed = await seal(env.CONNECTION_KEY, result.success.blob, binding);
    if (typeof refreshed === "string") return false;
    return await ctx.runMutation(makeFunctionReference<"mutation">("connection:reseal"), {
      connection, was: sealed, ...refreshed, expiresAt: result.success.expiresAt, refreshable: result.success.refreshable,
    }) === "kept";
  } finally {
    await ctx.runMutation(makeFunctionReference<"mutation">("connection:releaseRefresh"), { connection, sealed });
  }
}

export const issue = action({
  args: { connection: v.string(), job: jobIdentity },
  handler: async (ctx, { connection, job }) => {
    let authorized = await authorizedFor(ctx, connection);
    if (authorized.status !== "allowed" || !authorized.immutableIds?.length) return refusal("The repository has no pinned deployment grant on this connection");
    const hasTime = (value: Sealed) => value.expiresAt !== null && value.expiresAt >= Date.now() + lifetime + 120_000;
    if (!hasTime(authorized.connection)) {
      if (!(await renew(ctx, connection, authorized.connection))) return refusal("Cloudflare's connection could not be refreshed");
      authorized = await authorizedFor(ctx, connection);
      if (authorized.status !== "allowed" || !hasTime(authorized.connection)) return refusal("Cloudflare's connection cannot cover deployment and cleanup");
    }
    const issuedAt = Date.now();
    const token = await opened(authorized.connection);
    if (!token?.accessToken) return refusal("Cloudflare connection could not be opened");
    try {
      return await issueSkillSyncDeployment({
        caller, job: { repository: { id: pilot.repositoryId }, environment: pilot.environment, step: "deploy" },
        grant: pilot.grant, immutableIds: authorized.immutableIds, accountId: token.accountId,
        authorization: token.accessToken, resolveDeployment: () => resolveDeployment(token), expiresAt: issuedAt + lifetime,
        record: async ({ id: tokenId, expiresAt, deployment }) => {
          const receipt = crypto.randomUUID() + crypto.randomUUID();
          await ctx.runMutation(makeFunctionReference<"mutation">("pilot:save"), {
            receiptHash: await digest(receipt), connection, tokenId, issuedAt, expiresAt, deployment, job,
          });
          return receipt;
        },
      });
    } catch {
      return refusal("Cloudflare could not issue and record the deployment credential");
    }
  },
});

export const save = internalMutation({
  args: {
    receiptHash: v.string(), connection: v.string(), tokenId: v.string(), issuedAt: v.number(),
    expiresAt: v.number(), deployment: boundDeployment, job: jobIdentity,
  },
  handler: async (ctx, args) => {
    const id = await ctx.db.insert("deploymentReceipts", args);
    await ctx.scheduler.runAt(args.expiresAt, cleanupRef, { id });
  },
});
export const find = internalQuery({
  args: { receiptHash: v.string() },
  handler: (ctx, { receiptHash }) => ctx.db.query("deploymentReceipts").withIndex("by_receipt", q => q.eq("receiptHash", receiptHash)).unique(),
});
export const byId = internalQuery({ args: { id: v.id("deploymentReceipts") }, handler: (ctx, { id }) => ctx.db.get(id) });
export const update = internalMutation({
  args: { id: v.id("deploymentReceipts"), revokedAt: v.optional(v.number()), audit: v.optional(v.string()), flags: v.optional(v.array(v.string())) },
  handler: async (ctx, { id, ...values }) => {
    const row = await ctx.db.get(id);
    if (!row) return;
    if (values.revokedAt !== undefined && row.revokedAt === undefined) await ctx.db.patch(id, { revokedAt: values.revokedAt });
    if (values.audit !== undefined && (row.audit === undefined || row.audit === "unconfirmed" || values.audit === "flagged")) {
      await ctx.db.patch(id, { audit: values.audit, flags: values.flags ?? [] });
    }
  },
});

async function settle(ctx: ActionCtx, row: Doc<"deploymentReceipts">, recheck = false) {
  if (!recheck && row.revokedAt !== undefined && row.audit !== undefined && row.audit !== "unconfirmed") {
    return { status: "completed" as const, revoked: true, audit: row.audit, flags: row.flags ?? [] };
  }
  const sealed = await ctx.runQuery(makeFunctionReference<"query", { connection: string; organization: string }, Sealed | null>("connection:sealedOf"),
    { connection: row.connection, organization });
  const token = sealed === null ? null : await opened(sealed);
  if (!token?.accessToken || token.accountId !== row.deployment.accountId) {
    return refusal("The original Cloudflare account connection is unavailable for cleanup");
  }
  const input = {
    tokenId: row.tokenId, deployment: row.deployment, authorization: token.accessToken,
    issuedAt: row.issuedAt, finishedAt: row.revokedAt ?? Date.now(),
  };
  if (row.revokedAt === undefined) {
    try {
      await revokeDeployment(input);
      input.finishedAt = Date.now();
      await ctx.runMutation(updateRef, { id: row._id, revokedAt: input.finishedAt });
    } catch {
      return refusal("Cloudflare did not confirm revocation");
    }
  }
  try {
    const audit = await readDeploymentAudit(input);
    await ctx.runMutation(updateRef, { id: row._id, audit: audit.audit, flags: audit.flags });
    return { status: "completed" as const, ...audit };
  } catch {
    return { status: "completed" as const, revoked: true, audit: "unconfirmed" as const, flags: [] };
  }
}

export const complete = action({
  args: { receipt: v.string(), job: jobIdentity },
  handler: async (ctx, { receipt, job }) => {
    if (!/^[0-9a-f-]{72}$/.test(receipt)) return refusal("Deployment receipt is invalid");
    const row = await ctx.runQuery(findRef, { receiptHash: await digest(receipt) });
    if (row === null || !isCompletion(row.job, job)) return refusal("Deployment receipt is invalid for this job");
    return settle(ctx, row);
  },
});
export const cleanup = internalAction({
  args: { id: v.id("deploymentReceipts") },
  handler: async (ctx, { id }) => {
    const row = await ctx.runQuery(byIdRef, { id });
    if (row === null) return;
    const result = await settle(ctx, row, true);
    if ((result.status !== "completed" || result.audit === "unconfirmed") && Date.now() < row.expiresAt + 90_000) {
      await ctx.scheduler.runAfter(30_000, cleanupRef, { id });
    }
  },
});

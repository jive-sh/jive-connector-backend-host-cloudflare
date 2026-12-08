import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { deploymentPin, skillSyncDeployment as pilot } from "../src/skill-sync-deployment";
import { OAUTH_CLIENT_ID, SCOPES } from "../src/oauth-app";
import schema from "../src/component/schema";

const modules = {
  "/convex/_generated/api.js": async () => ({}),
  "/convex/connection.ts": () => import("../src/component/connection"),
  "/convex/deviceSignIn.ts": () => import("../src/component/deviceSignIn"),
  "/convex/pilot.ts": () => import("../src/component/pilot"),
  "/convex/deployments.ts": () => import("../src/component/deployments"),
};
const accountId = "a".repeat(32);
const workerId = "b".repeat(32);
const tokenId = "c".repeat(32);
const groupIds = ["d".repeat(32), "e".repeat(32)];
const owner = { owner: "local-person", organization: "jive-sh" };
const caller = { holder: `repository:${pilot.repositoryId}`, organization: owner.organization };
const job = {
  repository: { id: pilot.repositoryId, owner: "jive-sh", name: "skill-sync-service" },
  environment: "Production", step: "deploy", idToken: null,
};
const verifiedJob = { runId: "100", runAttempt: "1", checkRunId: "200", nonce: "issued", issuedAt: 10 };
const finishJob = { ...verifiedJob, nonce: "fresh", issuedAt: 11 };
const uses = [{ organization: owner.organization, reach: ["*"] }];

function setup() {
  const savedKey = process.env.CONNECTION_KEY;
  process.env.CONNECTION_KEY = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
  const t = convexTest(schema, modules);
  const calls: string[] = [];
  let approved = false;
  let accountCount = 1;
  let workerTag = workerId;
  let bindingId: string = pilot.databaseId;
  let savedPolicy: unknown;
  let expiresAt: string;
  const success = (result: unknown) => Response.json({ success: true, errors: [], result });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (resource: string | URL | Request, init?: RequestInit) => {
    const request = new Request(resource, init);
    const url = new URL(request.url);
    const path = url.pathname;
    calls.push(`${request.method} ${path}`);
    if (url.origin === "https://dash.cloudflare.com") {
      const form = new URLSearchParams(await request.text());
      expect(form.get("client_id")).toBe(OAUTH_CLIENT_ID);
      if (path === "/oauth2/device/auth") {
        expect(form.get("scope")?.split(" ")).toEqual([...SCOPES, "offline_access"]);
        return Response.json({
          device_code: "fixture-device-secret", user_code: "TEST-1234", expires_in: 300, interval: 5,
          verification_uri: "https://dash.cloudflare.com/oauth2/device",
        });
      }
      if (path === "/oauth2/token") {
        if (!approved) return Response.json({ error: "authorization_pending" }, { status: 400 });
        return Response.json({ access_token: "fixture-oauth", refresh_token: "fixture-refresh", expires_in: 3600 });
      }
      if (path === "/oauth2/revoke") return new Response(null, { status: 200 });
    }
    if (url.origin !== "https://api.cloudflare.com") throw new Error("Unexpected test origin");
    expect(request.headers.get("authorization")).toBe("Bearer fixture-oauth");
    if (path === "/client/v4/accounts") return success(Array.from({ length: accountCount }, (_, i) => ({
      id: i === 0 ? accountId : "f".repeat(32), name: `Fixture ${i + 1}`,
    })));
    const prefix = `/client/v4/accounts/${accountId}`;
    if (path === `${prefix}/workers/scripts`) return success([{ id: pilot.worker, tag: workerTag }]);
    if (path === `${prefix}/d1/database/${pilot.databaseId}`) return success({ uuid: pilot.databaseId });
    if (path === `${prefix}/workers/scripts/${pilot.worker}/settings`) {
      return success({ bindings: [{ name: "DB", type: "d1", id: bindingId }] });
    }
    if (path === `${prefix}/tokens/permission_groups`) return success([
      { id: groupIds[0], name: "Workers Scripts Write", scopes: ["com.cloudflare.api.account"] },
      { id: groupIds[1], name: "D1 Write", scopes: ["com.cloudflare.api.account"] },
    ]);
    if (path === `${prefix}/tokens` && request.method === "POST") {
      const body = await request.json() as { policies: unknown; expires_on: string };
      expiresAt = body.expires_on;
      savedPolicy = body.policies;
      return success({ id: tokenId, value: "fixture-ci" });
    }
    if (path === `${prefix}/tokens/${tokenId}` && request.method === "DELETE") return success({ id: tokenId });
    if (path === `${prefix}/logs/audit`) return success([{ actor: { token_id: tokenId }, raw: { method: "POST" }, resource: { id: workerId } }]);
    if (path === `${prefix}/tokens/${tokenId}`) return success({ id: tokenId, policies: savedPolicy, expires_on: expiresAt });
    throw new Error("Unexpected Cloudflare test request");
  }) as typeof fetch;

  const action = (name: string, args: Record<string, unknown>) => t.action(makeFunctionReference<"action">(name), args);
  const poll = (requestId: string) => action("deviceSignIn:poll", { ...owner, requestId, uses });
  const permitPoll = () => t.run(async ({ db }) => {
    const row = await db.query("deviceSignIns").unique();
    if (row?.state.status !== "waiting") throw new Error("Expected a waiting sign-in");
    await db.patch(row._id, { state: { ...row.state, pollAt: Date.now() - 1 } });
  });
  const complete = async () => {
    const started = await action("deviceSignIn:start", owner);
    expect(started).toMatchObject({ status: "started", userCode: "TEST-1234", verificationUrl: "https://dash.cloudflare.com/oauth2/device" });
    expect(JSON.stringify(started)).not.toContain("fixture-device-secret");
    await permitPoll();
    expect(await poll(started.requestId)).toMatchObject({ status: "pending" });
    await permitPoll();
    approved = true;
    return poll(started.requestId);
  };
  return {
    t, action, complete, calls,
    replaceWorker: () => { workerTag = "0".repeat(32); },
    replaceBinding: () => { bindingId = "unexpected-database"; },
    anotherAccount: () => { accountCount = 2; },
    cleanup: () => {
      globalThis.fetch = originalFetch;
      if (savedKey === undefined) delete process.env.CONNECTION_KEY;
      else process.env.CONNECTION_KEY = savedKey;
    },
  };
}

test("sign-in seals the refresh material, then one pinned Production grant permits issuance", async () => {
  const fake = setup();
  try {
    const connected = await fake.complete();
    expect(connected).toMatchObject({ status: "connected", account: "Fixture 1" });
    const rows = await fake.t.run(({ db }) => db.query("connections").collect());
    const stored = JSON.stringify(rows);
    expect(rows).toHaveLength(1);
    expect(stored).toContain(accountId);
    expect(stored).not.toContain("fixture-oauth");
    expect(stored).not.toContain("fixture-refresh");
    const connection = connected.connectionId;
    const issue = () => fake.action("pilot:issue", { connection, job: verifiedJob });
    fake.calls.length = 0;
    expect(await issue()).toMatchObject({ status: "refused" });
    expect(fake.calls).toEqual([]);

    await fake.t.mutation(makeFunctionReference<"mutation">("connection:allow"), {
      connection, organization: owner.organization, holder: caller.holder,
      grants: [{ ...pilot.grant, immutableId: deploymentPin({ accountId, worker: pilot.worker, workerId, databaseId: pilot.databaseId }) }],
    });
    expect(await fake.action("connection:issue", { connection, caller, job, grant: pilot.grant })).toMatchObject({ status: "refused" });
    expect(fake.calls).toEqual([]);
    const issued = await issue();
    expect(issued).toMatchObject({
      status: "issued", variables: { CLOUDFLARE_API_TOKEN: "fixture-ci", CLOUDFLARE_ACCOUNT_ID: accountId },
    });
    const receipt = issued.variables.JIVE_CLOUDFLARE_RECEIPT;
    const receipts = await fake.t.run(({ db }) => db.query("deploymentReceipts").collect());
    expect(JSON.stringify(receipts)).not.toContain(receipt);
    expect(JSON.stringify(receipts)).not.toContain("fixture-ci");
    const complete = (job = finishJob) => fake.action("pilot:complete", { receipt, job });
    for (const identity of [verifiedJob, { ...finishJob, checkRunId: "999" }, { ...finishJob, runAttempt: "2" },
      { ...finishJob, runId: "300" }, { ...finishJob, issuedAt: 9 }]) {
      expect(await complete(identity)).toMatchObject({ status: "refused" });
    }
    expect(fake.calls.some(call => call.startsWith("DELETE"))).toBe(false);
    expect(await complete()).toMatchObject({ status: "completed", revoked: true, audit: "observed" });
    expect(await complete()).toMatchObject({ status: "completed", revoked: true, audit: "observed" });
    expect(fake.calls.filter(call => call.startsWith("DELETE"))).toHaveLength(1);
    // A cancelled runner sends no completion. Exercise the scheduler's stored action directly.
    expect(await issue()).toMatchObject({ status: "issued" });
    const pending = await fake.t.run(({ db }) => db.query("deploymentReceipts").collect());
    const scheduled = await fake.t.run(({ db }) => db.system.query("_scheduled_functions").collect());
    expect(scheduled.some(row => row.name.endsWith("pilot:cleanup") && row.scheduledTime === pending[1]!.expiresAt)).toBe(true);
    await fake.action("pilot:cleanup", { id: pending[1]!._id });
    expect(await fake.t.run(({ db }) => db.get(pending[1]!._id))).toMatchObject({ revokedAt: expect.any(Number), audit: "observed" });
    fake.calls.length = 0;
    fake.replaceBinding();
    expect(await issue()).toMatchObject({ status: "refused" });
    fake.replaceWorker();
    expect(await issue()).toMatchObject({ status: "refused" });
    expect(fake.calls.every((call) => call.startsWith("GET"))).toBe(true);
  } finally {
    fake.cleanup();
  }
});

test("refuses a sign-in with multiple accounts and revokes its refresh token", async () => {
  const fake = setup();
  try {
    fake.anotherAccount();
    expect(await fake.complete()).toMatchObject({ status: "refused" });
    expect(fake.calls).toContain("POST /oauth2/revoke");
    expect(await fake.t.run(({ db }) => db.query("connections").collect())).toEqual([]);
  } finally {
    fake.cleanup();
  }
});

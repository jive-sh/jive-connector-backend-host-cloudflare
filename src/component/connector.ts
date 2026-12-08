import { Effect, Layer, pipe } from "effect";
import { defineConnector, type ConnectorSystem } from "jive-abstract-connector";
import { backendHostWithDeployments } from "jive-abstract-connector-backend-host";
import { deploymentPin, skillSyncDeployment, type Deployment } from "../skill-sync-deployment";
import { CLOUDFLARE, cloudflareHttpLayer } from "./cloudflare/http/impl";
import type { CloudflareToken } from "./cloudflare/http/interface";
import { CloudflareFailure, REFUSALS } from "./cloudflare/failure";
import * as signIn from "./cloudflare/signIn";

const API = CLOUDFLARE.api;
const refused = { status: "refused", reason: "This connector deploys an existing Worker and its D1 database" } as const;
const missing = { status: "missing" } as const;

async function cloudflareRead<T>(token: CloudflareToken, path: string): Promise<T | null> {
  if (!/^[a-f0-9]{32}$/.test(token.accountId) || !token.accessToken) return null;
  const response = await fetch(`${API}/accounts/${token.accountId}/${path}`, {
    headers: { authorization: `Bearer ${token.accessToken}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return null;
  const body = await response.json() as { success?: boolean; result?: T };
  return body.success === true ? body.result ?? null : null;
}

export async function resolveDeployment(token: CloudflareToken): Promise<Deployment | null> {
  const { worker, databaseId } = skillSyncDeployment;
  const scripts = await cloudflareRead<{ id?: string; tag?: string }[]>(token, "workers/scripts");
  const matches = scripts?.filter(({ id }) => id === worker);
  const workerId = matches?.length === 1 ? matches[0]?.tag : undefined;
  if (typeof workerId !== "string" || !/^[a-f0-9]{32}$/.test(workerId)) return null;
  const database = await cloudflareRead<{ uuid?: string }>(token, `d1/database/${databaseId}`);
  if (database?.uuid !== databaseId) return null;
  const settings = await cloudflareRead<{ bindings?: { name?: string; type?: string; id?: string; database_id?: string }[] }>(
    token, `workers/scripts/${worker}/settings`,
  );
  const bindings = settings?.bindings?.filter(({ name }) => name === "DB");
  const binding = bindings?.length === 1 ? bindings[0] : undefined;
  if (binding?.type !== "d1" || (binding.id ?? binding.database_id) !== databaseId) return null;
  return { accountId: token.accountId, worker, workerId, databaseId };
}

function attempt<A>(task: () => Promise<A>) {
  return Effect.tryPromise({
    try: task,
    catch: () => new CloudflareFailure({ message: "Cloudflare could not verify the deployment or issue its credential" }),
  });
}

function run<A>(task: Effect.Effect<A, CloudflareFailure, import("./cloudflare/http/interface").CloudflareHttp>) {
  return pipe(task, Effect.provide(Layer.suspend(() => cloudflareHttpLayer(CLOUDFLARE))));
}

function resourceOf(deployment: Deployment) {
  const id = skillSyncDeployment.grant.instance;
  return {
    id, name: id, accountId: deployment.accountId,
    compute: { type: "worker", immutableId: deployment.workerId },
    storage: [{ type: "d1", immutableId: deployment.databaseId }],
  };
}

export const startDevice = () => run(Effect.gen(signIn.startDevice));

export const refreshCloudflare = (input: { readonly blob: string }) => run(Effect.gen(() => signIn.refresh(input)));

const cloudflare = {
  system: "cloudflare",
  refusals: REFUSALS,
  exchange: (input: { readonly blob: string }) => run(Effect.gen(() => signIn.exchange(input))),
  refresh: refreshCloudflare,
  end: ({ token }: { readonly token: CloudflareToken }) => run(Effect.gen(() => signIn.endToken(token))),
  secretsOf: signIn.secretsOf,
  tokenOf: signIn.tokenOf,
  issue: () => Effect.succeed({ status: "refused" as const, reason: "Use the signed Cloudflare pilot endpoint" }),
  resources: {
    server: {
      create: () => Effect.succeed(refused),
      update: () => Effect.succeed(refused),
      remove: () => Effect.succeed(refused),
      get: () => Effect.succeed(missing),
      list: () => Effect.succeed([]),
    },
    deployment: {
      create: () => Effect.succeed(refused),
      update: () => Effect.succeed(refused),
      remove: () => Effect.succeed(refused),
      get: ({ token, id, immutableIds }) => attempt(async () => {
        if (id !== skillSyncDeployment.grant.instance) return missing;
        const deployment = await resolveDeployment(token);
        if (deployment === null || (immutableIds !== null && !immutableIds.includes(deploymentPin(deployment)))) return missing;
        return { status: "found" as const, resource: resourceOf(deployment) };
      }),
      list: ({ token }) => attempt(async () => {
        const deployment = await resolveDeployment(token);
        return deployment === null ? [] : [resourceOf(deployment)];
      }),
    },
  },
} satisfies ConnectorSystem<readonly [typeof backendHostWithDeployments], CloudflareToken>;

export const connector: ReturnType<typeof defineConnector<readonly [typeof backendHostWithDeployments], CloudflareToken>> =
  defineConnector({ providers: [backendHostWithDeployments], system: cloudflare });

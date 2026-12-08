import type { Deployment } from "./skill-sync-deployment";

interface AuditEntry {
  readonly id?: string;
  readonly actor?: { readonly token_id?: string };
  readonly action?: { readonly type?: string };
  readonly raw?: { readonly method?: string };
  readonly resource?: { readonly id?: string };
}

interface AuditInput {
  readonly deployment: Deployment;
  readonly tokenId: string;
  readonly authorization: string;
  readonly issuedAt: number;
  readonly finishedAt: number;
  readonly fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
}

function tokenApi({ deployment, tokenId, authorization, fetch: request = fetch }: AuditInput) {
  if (![deployment.accountId, tokenId].every((id) => /^[a-f0-9]{32}$/.test(id))) {
    throw new Error("Invalid deployment completion record");
  }
  const base = `https://api.cloudflare.com/client/v4/accounts/${deployment.accountId}`;
  return { request, base, headers: { authorization: `Bearer ${authorization}` } };
}

export async function revokeDeployment(input: AuditInput) {
  const { request, base, headers } = tokenApi(input);
  const revoke = await request(`${base}/tokens/${input.tokenId}`, {
    method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  if (revoke.status === 404) {
    const read = await request(`${base}/tokens/${input.tokenId}`, {
      headers, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (read.status === 404) return;
  }
  if (!revoke.ok || (await revoke.json() as { success?: boolean }).success !== true) {
    throw new Error("Cloudflare did not confirm deployment token revocation");
  }
}

export async function readDeploymentAudit(input: AuditInput) {
  const { deployment, tokenId, issuedAt, finishedAt } = input;
  if (!Number.isFinite(issuedAt) || !Number.isFinite(finishedAt) || finishedAt < issuedAt) {
    throw new Error("Invalid deployment audit window");
  }
  const { request, base, headers } = tokenApi(input);
  const url = new URL(`${base}/logs/audit`);
  url.searchParams.set("since", new Date(issuedAt).toISOString());
  url.searchParams.set("before", new Date(finishedAt + 1_000).toISOString());
  url.searchParams.set("limit", "1000");
  const outside = new Set<string>();
  const visited = new Set<string>();
  let attributableEvents = 0;
  for (let page = 0; page < 40; page++) {
    const response = await request(url, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Cloudflare refused the deployment audit read");
    const body = await response.json() as {
      success?: boolean;
      result?: AuditEntry[];
      result_info?: { cursor?: string };
    };
    if (body.success !== true || !Array.isArray(body.result)) throw new Error("Cloudflare returned an incomplete deployment audit");
    for (const entry of body.result) {
      if (entry.actor?.token_id !== tokenId) continue;
      if (entry.action?.type === "view" || entry.raw?.method === "GET" || entry.raw?.method === "HEAD") continue;
      attributableEvents++;
      const resourceId = entry.resource?.id;
      if (resourceId !== deployment.workerId && resourceId !== deployment.worker && resourceId !== deployment.databaseId) {
        outside.add(entry.id && /^[a-zA-Z0-9-]{1,64}$/.test(entry.id) ? entry.id : "unclassified");
      }
    }
    const cursor = body.result_info?.cursor;
    if (!cursor) return {
      revoked: true as const,
      audit: outside.size ? "flagged" as const : attributableEvents ? "observed" as const : "unconfirmed" as const,
      attributableEvents,
      flags: [...outside],
    };
    if (visited.has(cursor)) break;
    visited.add(cursor);
    url.searchParams.set("cursor", cursor);
  }
  throw new Error("Cloudflare did not return the complete deployment audit window");
}


export async function finishDeployment(input: AuditInput) {
  await revokeDeployment(input);
  return readDeploymentAudit(input);
}

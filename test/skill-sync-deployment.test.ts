import { expect, test } from "bun:test";
import { deploymentPin, issueSkillSyncDeployment, skillSyncDeployment as pilot } from "../src/skill-sync-deployment";

const accountId = "a".repeat(32);
const workers = "b".repeat(32);
const d1 = "c".repeat(32);
const tokenId = "d".repeat(32);
const scope = "com.cloudflare.api.account";
const savedPolicy = {
  effect: "allow",
  permission_groups: [{ id: workers }, { id: d1 }],
  resources: { [`${scope}.${accountId}`]: "*" },
};
const deployment = { accountId, worker: pilot.worker, workerId: "worker-fixture-id", databaseId: pilot.databaseId };

const fixture = () => ({
  caller: { holder: `repository:${pilot.repositoryId}`, organization: "jive-sh" },
  job: { repository: { id: pilot.repositoryId as string }, environment: "Production", step: "deploy" },
  grant: pilot.grant,
  immutableIds: [deploymentPin(deployment)] as readonly string[] | null,
  resolveDeployment: async () => deployment,
  accountId,
  authorization: "fixture-oauth",
  expiresAt: Date.now() + 60_000,
});

function cloudflare(expiresAt: number, policy = savedPolicy) {
  const calls: string[] = [];
  const request = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    if (url.endsWith("/permission_groups")) return Response.json({
      success: true,
      result: [
        { name: "Workers Scripts Write", id: workers, scopes: [scope] },
        { name: "D1 Write", id: d1, scopes: [scope] },
      ],
    });
    if (init.method === "POST") {
      expect(JSON.parse(String(init.body))).toMatchObject({
        expires_on: new Date(expiresAt).toISOString(),
        policies: [savedPolicy],
      });
      return Response.json({ success: true, result: { id: tokenId, value: "fixture-issued" } });
    }
    return Response.json({
      success: true,
      result: { id: tokenId, expires_on: new Date(expiresAt).toISOString(), policies: [policy] },
    });
  }) as typeof fetch;
  return { request, calls };
}

test("issues only after reading back the exact account policy and expiry", async () => {
  const input = fixture();
  const { request, calls } = cloudflare(input.expiresAt);
  expect(await issueSkillSyncDeployment({ ...input, fetch: request })).toEqual({
    status: "issued",
    expiresAt: input.expiresAt,
    variables: { CLOUDFLARE_API_TOKEN: "fixture-issued", CLOUDFLARE_ACCOUNT_ID: accountId },
  });
  expect(calls.map((call) => call.split(" ")[0])).toEqual(["GET", "POST", "GET"]);
});

test("wrong signed repository or environment, unpinned or replaced target, and wrong account fail before Cloudflare", async () => {
  const input = fixture();
  const { request, calls } = cloudflare(input.expiresAt);
  const cases = [
    { ...input, job: { ...input.job, repository: { id: "42" } } },
    { ...input, job: { ...input.job, environment: "production" } },
    { ...input, caller: { ...input.caller, holder: "repository:42" } },
    { ...input, immutableIds: null },
    { ...input, resolveDeployment: async () => ({ ...deployment, workerId: "replaced" }) },
    { ...input, resolveDeployment: async () => ({ ...deployment, databaseId: "different" }) },
    { ...input, accountId: "e".repeat(32) },
  ];
  for (const candidate of cases) {
    expect((await issueSkillSyncDeployment({ ...candidate, fetch: request })).status).toBe("refused");
  }
  expect(calls).toEqual([]);
});

test("a mismatched saved policy is revoked and never issued", async () => {
  const input = fixture();
  const { request, calls } = cloudflare(input.expiresAt, { ...savedPolicy, resources: { "*": "*" } });
  await expect(issueSkillSyncDeployment({ ...input, fetch: request })).rejects.toThrow("different deployment token policy");
  expect(calls.at(-1)).toBe(`DELETE /client/v4/accounts/${accountId}/tokens/${tokenId}`);
});

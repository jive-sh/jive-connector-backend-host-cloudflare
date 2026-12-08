import { expect, test } from "bun:test";
import { finishDeployment } from "../src/deployment-audit";

const tokenId = "c".repeat(32);
const input = {
  tokenId, authorization: "fixture-oauth",
  deployment: { accountId: "a".repeat(32), workerId: "b".repeat(32), worker: "bound-worker", databaseId: "bound-db" },
  issuedAt: 1_000, finishedAt: 2_000,
};
const event = (id: string, resourceId?: string, actor = tokenId) => ({
  id, actor: { token_id: actor }, raw: { method: "POST" }, resource: { id: resourceId },
});

test("revokes before paging the audit and flags outside or unclassified writes by the issued token", async () => {
  const calls: string[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const target = new URL(url);
    calls.push(`${init?.method ?? "GET"} ${target.pathname}`);
    if (init?.method === "DELETE") return Response.json({ success: true });
    if (!target.searchParams.has("cursor")) return Response.json({
      success: true, result_info: { cursor: "next" },
      result: [event("in-pair", input.deployment.databaseId), event("other-job", "outside", "another-token")],
    });
    return Response.json({ success: true, result: [event("outside", "other-worker"), event("unknown")] });
  });
  expect(await finishDeployment({ ...input, fetch })).toEqual({
    revoked: true, audit: "flagged", attributableEvents: 3, flags: ["outside", "unknown"],
  });
  expect(calls.map((call) => call.split(" ")[0])).toEqual(["DELETE", "GET", "GET"]);
});

test("an empty audit cannot confirm which resources a token changed", async () => {
  const fetch = (async () => Response.json({ success: true, result: [] }));
  expect(await finishDeployment({ ...input, fetch })).toMatchObject({ revoked: true, audit: "unconfirmed" });
});

test("a refusal to revoke stops before audit", async () => {
  let calls = 0;
  const fetch = (async () => {
    calls++;
    return new Response(null, { status: 403 });
  });
  await expect(finishDeployment({ ...input, fetch })).rejects.toThrow("did not confirm deployment token revocation");
  expect(calls).toBe(1);
});

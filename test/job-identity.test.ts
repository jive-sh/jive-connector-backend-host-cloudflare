import { expect, test } from "bun:test";
import { isCompletion, pilotJob } from "../src/job-identity";

const now = 100_000;
const claims = {
  repository: "jive-sh/skill-sync-service", repository_id: "1460939388", ref: "refs/heads/main",
  workflow_ref: "jive-sh/skill-sync-service/.github/workflows/pipeline.yml@refs/heads/main",
  job_workflow_ref: "jive-sh/jive/.github/workflows/reusable-pipeline.yml@refs/heads/main",
  environment: "Production", run_id: "10", run_attempt: "1", check_run_id: "20", jti: "issued", iat: 98,
};

test("only the signed pilot workflow and complete run identity are accepted", () => {
  expect(pilotJob(claims, now)).toEqual({ runId: "10", runAttempt: "1", checkRunId: "20", nonce: "issued", issuedAt: 98 });
  for (const change of [
    { repository_id: "11" }, { environment: "Staging" }, { ref: "refs/heads/branch" },
    { workflow_ref: "different" }, { job_workflow_ref: "different" }, { run_id: "" },
    { check_run_id: undefined }, { run_attempt: "0" }, { jti: undefined }, { iat: 101 },
  ]) expect(pilotJob({ ...claims, ...change }, now)).toBeNull();
  expect(pilotJob(claims, now + 121_000)).toBeNull();
});

test("completion refuses the original JWT and another run, attempt or job", () => {
  const issued = pilotJob(claims, now)!;
  expect(isCompletion(issued, { ...issued, nonce: "fresh" })).toBe(true);
  expect(isCompletion(issued, issued)).toBe(false);
  for (const change of [{ runId: "11" }, { runAttempt: "2" }, { checkRunId: "21" }, { issuedAt: 97 }]) {
    expect(isCompletion(issued, { ...issued, nonce: "fresh", ...change })).toBe(false);
  }
});

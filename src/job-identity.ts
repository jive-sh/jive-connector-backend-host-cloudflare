/** Call only with claims authenticated by installCiHttp. None of these fields come from the request body. */
export function pilotJob(claims: Readonly<Record<string, unknown>>, now = Date.now()) {
  const repo = "jive-sh/skill-sync-service";
  const ref = "refs/heads/main";
  if (claims.repository !== repo || claims.repository_id !== "1460939388"
    || claims.ref !== ref || claims.workflow_ref !== `${repo}/.github/workflows/pipeline.yml@${ref}`
    || claims.job_workflow_ref !== `jive-sh/jive/.github/workflows/reusable-pipeline.yml@${ref}`
    || claims.environment !== "Production") return null;
  const { run_id, run_attempt, check_run_id, jti, iat } = claims;
  const number = (value: unknown): value is string => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
  if (!number(run_id) || !number(run_attempt) || !number(check_run_id)
    || typeof jti !== "string" || !/^[\w-]{1,128}$/.test(jti)
    || typeof iat !== "number" || !Number.isSafeInteger(iat) || iat * 1000 > now
    || now - iat * 1000 > 120_000) return null;
  return { runId: run_id, runAttempt: run_attempt, checkRunId: check_run_id, nonce: jti, issuedAt: iat };
}

export type PilotJob = NonNullable<ReturnType<typeof pilotJob>>;

export function isCompletion(issued: PilotJob, completed: PilotJob) {
  return issued.runId === completed.runId && issued.runAttempt === completed.runAttempt
    && issued.checkRunId === completed.checkRunId && issued.nonce !== completed.nonce
    && completed.issuedAt >= issued.issuedAt;
}

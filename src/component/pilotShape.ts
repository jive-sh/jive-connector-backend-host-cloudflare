import { v } from "convex/values";

export const jobIdentity = v.object({
  runId: v.string(), runAttempt: v.string(), checkRunId: v.string(), nonce: v.string(), issuedAt: v.number(),
});
export const boundDeployment = v.object({
  accountId: v.string(), worker: v.string(), workerId: v.string(), databaseId: v.string(),
});

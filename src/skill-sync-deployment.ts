import { revokeDeployment } from "./deployment-audit";
import { issueDeployToken } from "./deploy-token";

export const skillSyncDeployment = {
  repositoryId: "1460939388",
  environment: "Production",
  grant: { resourceType: "deployment", instance: "skill-sync-service", permission: "deploy" },
  worker: "jive-skill-sync",
  databaseId: "dfdfeddf-7624-4bb9-84f5-4044c2518736",
} as const;

export interface Deployment {
  readonly accountId: string;
  readonly worker: string;
  readonly workerId: string;
  readonly databaseId: string;
}

/** Grant pins refer to both provider resources on the account, never just a reusable name. */
export const deploymentPin = (deployment: Deployment) =>
  JSON.stringify([deployment.accountId, deployment.workerId, deployment.databaseId]);

export async function issueSkillSyncDeployment(input: {
  readonly caller: { readonly holder: string; readonly organization: string };
  readonly job: { readonly repository: { readonly id: string }; readonly environment: string | null; readonly step: string };
  readonly grant: { readonly resourceType: string; readonly instance: string; readonly permission: string };
  readonly immutableIds: readonly string[] | null;
  readonly resolveDeployment: () => Promise<Deployment | null>;
  readonly accountId: string;
  readonly authorization: string;
  readonly expiresAt: number;
  readonly fetch?: typeof fetch;
  readonly record?: (issued: { id: string; expiresAt: number; deployment: Deployment }) => Promise<string>;
}) {
  const pilot = skillSyncDeployment;
  if (input.caller.organization !== "jive-sh" || input.caller.holder !== `repository:${pilot.repositoryId}`
    || input.job.repository.id !== pilot.repositoryId || input.job.environment !== pilot.environment
    || input.job.step !== "deploy" || input.grant.resourceType !== pilot.grant.resourceType
    || input.grant.instance !== pilot.grant.instance || input.grant.permission !== pilot.grant.permission
    || input.immutableIds === null || input.immutableIds.length === 0) {
    return { status: "refused" as const, reason: "A pinned skill-sync-service Production deployment grant is required" };
  }

  const deployment = await input.resolveDeployment();
  if (deployment === null || deployment.worker !== pilot.worker || deployment.databaseId !== pilot.databaseId
    || deployment.accountId !== input.accountId || !input.immutableIds.includes(deploymentPin(deployment))) {
    return { status: "refused" as const, reason: "Cloudflare does not hold the Worker and D1 pair named by the grant" };
  }
  const issued = await issueDeployToken(input);
  let receipt: string | undefined;
  try {
    receipt = await input.record?.({ id: issued.id, expiresAt: issued.expiresAt, deployment });
  } catch {
    await revokeDeployment({
      deployment, tokenId: issued.id, authorization: input.authorization,
      issuedAt: 0, finishedAt: Date.now(), fetch: input.fetch,
    });
    throw new Error("Cloudflare deployment receipt could not be saved");
  }
  return {
    status: "issued" as const,
    expiresAt: issued.expiresAt,
    variables: {
      CLOUDFLARE_API_TOKEN: issued.value, CLOUDFLARE_ACCOUNT_ID: input.accountId,
      ...(receipt === undefined ? {} : { JIVE_CLOUDFLARE_RECEIPT: receipt }),
    },
  };
}

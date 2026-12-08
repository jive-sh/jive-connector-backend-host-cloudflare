const permissionNames = ["Workers Scripts Write", "D1 Write"] as const;
const accountScope = "com.cloudflare.api.account";
const accountIdPattern = /^[a-f0-9]{32}$/;

interface PermissionGroup {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly string[];
}

interface TokenMetadata {
  readonly id: string;
  readonly expires_on?: string;
  readonly policies?: readonly {
    readonly effect: string;
    readonly permission_groups: readonly { readonly id: string }[];
    readonly resources: Readonly<Record<string, unknown>>;
  }[];
}

const exactIds = (actual: readonly string[], expected: readonly string[]) =>
  actual.length === expected.length && expected.every((id) => actual.includes(id));

export async function issueDeployToken(input: {
  readonly accountId: string;
  readonly authorization: string;
  readonly expiresAt: number;
  readonly fetch?: typeof fetch;
}) {
  if (!accountIdPattern.test(input.accountId) || !Number.isFinite(input.expiresAt) || input.expiresAt <= Date.now()) {
    throw new Error("The Cloudflare account or deployment deadline is invalid");
  }

  const request = input.fetch ?? fetch;
  const collection = `https://api.cloudflare.com/client/v4/accounts/${input.accountId}/tokens`;
  async function call<Result>(url: string, method: string, body?: unknown): Promise<Result> {
    const response = await request(url, {
      method,
      redirect: "error",
      headers: { authorization: `Bearer ${input.authorization}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Cloudflare account token API refused ${method} (HTTP ${response.status})`);
    const answer = await response.json() as { success?: boolean; result: Result };
    if (answer.success !== true) throw new Error(`Cloudflare account token API refused ${method}`);
    return answer.result;
  }

  const groups = await call<PermissionGroup[]>(`${collection}/permission_groups`, "GET");
  const permissionIds = permissionNames.map((name) => {
    const matching = groups.filter((group) => group.name === name && group.scopes.includes(accountScope));
    if (matching.length !== 1 || !accountIdPattern.test(matching[0]!.id)) {
      throw new Error(`Cloudflare did not return exactly one account permission for ${name}`);
    }
    return matching[0]!.id;
  });

  const resource = `${accountScope}.${input.accountId}`;
  const created = await call<TokenMetadata & { value?: string }>(collection, "POST", {
    name: "Jive skill-sync-service production deploy",
    expires_on: new Date(input.expiresAt).toISOString(),
    policies: [{ effect: "allow", permission_groups: permissionIds.map((id) => ({ id })), resources: { [resource]: "*" } }],
  });
  if (!accountIdPattern.test(created.id)) throw new Error("Cloudflare did not return an account token ID");

  const tokenUrl = `${collection}/${created.id}`;
  try {
    // The details endpoint returns the stored policy without exposing the new token's value.
    const saved = await call<TokenMetadata>(tokenUrl, "GET");
    const expiresAt = Date.parse(saved.expires_on ?? "");
    const policy = saved.policies?.[0];
    if (saved.id !== created.id || !created.value || !Number.isFinite(expiresAt)
      || expiresAt <= Date.now() || expiresAt > input.expiresAt
      || saved.policies?.length !== 1 || policy?.effect !== "allow"
      || Object.keys(policy.resources).length !== 1 || policy.resources[resource] !== "*"
      || !exactIds(policy.permission_groups.map(({ id }) => id), permissionIds)) {
      throw new Error("Cloudflare saved a different deployment token policy or expiry");
    }
    return { id: created.id, value: created.value, expiresAt };
  } catch (error) {
    await call(tokenUrl, "DELETE").catch(() => {
      throw new Error("Cloudflare could not revoke an unverified deployment token");
    });
    throw error;
  }
}

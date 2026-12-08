import { Effect, Option, Schema, pipe } from "effect";
import { DEVICE_GRANT, REFRESH_SCOPE, SCOPES } from "../../oauth-app";
import { decoded, succeeded, unexpected } from "./answers";
import { CloudflareFailure, REFUSALS } from "./failure";
import { CloudflareHttp, type CloudflareToken } from "./http/interface";

/**
 * Exchanges what the `cf` CLI's sign-in brought, renews the sealed credential, and ends this sign-in, each the way
 * @cloudflare/workers-auth 0.19.2 does it:
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/token-exchange.ts
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/device-flow.ts
 */

export interface Credential {
  readonly blob: string;
  readonly expiresAt: number | null;
  readonly refreshable: boolean;
}

/** The device code `deviceSignIn.poll` brings, never a token. */
const ConnectBlob = Schema.fromJsonString(Schema.Struct({ deviceCode: Schema.String }));

/** RFC 8628 §3.2. */
const DeviceAuthorization = Schema.fromJsonString(Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optionalKey(Schema.String),
  expires_in: Schema.Number,
  interval: Schema.optionalKey(Schema.Number),
}));

const StoredToken = Schema.fromJsonString(Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.NullOr(Schema.String),
  accountId: Schema.String,
  accountName: Schema.String,
}));

/** RFC 6749 §5.1 and §5.2. Cloudflare answers a pending device sign-in with `error` and HTTP 400. */
const TokenAnswer = Schema.fromJsonString(Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  token_type: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  refresh_token: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
}));

const Envelope = <A extends Schema.ConstraintDecoder<unknown>>(result: A) => Schema.fromJsonString(Schema.Struct({
  success: Schema.Boolean,
  errors: Schema.Array(Schema.Struct({ code: Schema.Number, message: Schema.String })),
  result: Schema.optionalKey(result),
  result_info: Schema.optionalKey(Schema.Struct({
    page: Schema.optionalKey(Schema.Number),
    total_pages: Schema.optionalKey(Schema.Number),
  })),
}));

const Account = Schema.Struct({ id: Schema.String, name: Schema.String });
const Accounts = Envelope(Schema.Array(Account));

/** RFC 8628 §3.5's errors while the person hasn't finished, as this connector's refusals. */
const DEVICE_ERRORS = new Map<string, "pending" | "slowDown" | "denied" | "expired">([
  ["authorization_pending", "pending"],
  ["slow_down", "slowDown"],
  ["access_denied", "denied"],
  ["expired_token", "expired"],
]);

/** RFC 8628 §3.5: five seconds when the server names no interval. */
const DEVICE_INTERVAL_SECONDS = 5;
const LONGEST_DEVICE_SECONDS = 1800;
const DEVICE_CODE = /^[\x21-\x7e]{1,1024}$/;
const USER_CODE = /^[A-Za-z0-9-]{1,32}$/;

const EMPTY: CloudflareToken = { accessToken: "", refreshToken: null, accountId: "", accountName: "" };
const PER_PAGE = 50;
const MOST_PAGES = 40;

/** The token Cloudflare's own calls carry, out of a sealed blob. A blob this connector didn't write holds none. */
export const tokenOf = (blob: string): CloudflareToken => pipe(
  Schema.decodeUnknownOption(StoredToken)(blob),
  Option.getOrElse(() => EMPTY),
);

/** Every secret in the token. Never an empty text, which every answer would hold. */
export const secretsOf = ({ accessToken, refreshToken }: CloudflareToken): ReadonlyArray<string> =>
  [accessToken, refreshToken].filter((secret): secret is string => secret !== null && secret !== "");

/**
 * Ends this sign-in at Cloudflare: its refresh token, as `cf auth logout` revokes, or its access token when it has none.
 * RFC 7009 §2.2 answers 200 for a token already revoked, so one already ended is fine.
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/flow.ts#L470-L476
 */
export function* endToken(token: CloudflareToken): Effect.fn.Return<void, CloudflareFailure, CloudflareHttp> {
  const http = yield* CloudflareHttp;
  const answer = yield* http.revoke(token.refreshToken !== null && token.refreshToken !== ""
    ? { token: token.refreshToken, hint: "refresh_token" }
    : { token: token.accessToken, hint: "access_token" });
  if (!succeeded(answer)) return yield* unexpected({ answer, doing: "ending the Cloudflare sign-in" });
}

const grantedScopes = (scope: string): ReadonlySet<string> => new Set(scope.split(" ").filter((name) => name !== "" && name !== REFRESH_SCOPE));

/** Exactly the scopes asked for. RFC 6749 §5.1: an answer without `scope` granted what was asked. */
const isAskedScope = (scope: string | undefined): boolean => {
  if (scope === undefined) return true;
  const given = grantedScopes(scope);
  return given.size === SCOPES.length && SCOPES.every((name) => given.has(name));
};

/** Asks the token endpoint, and keeps a token only when it has exactly the scopes asked for. */
function* askForToken({ form, refusedAs }: {
  readonly form: Readonly<Record<string, string>>;
  readonly refusedAs: "signInRefused" | "refreshRefused";
}): Effect.fn.Return<{ readonly accessToken: string; readonly refreshToken: string | null; readonly expiresAt: number }, CloudflareFailure, CloudflareHttp> {
  const doing = "signing in to Cloudflare";
  const http = yield* CloudflareHttp;
  // Measured before the request, so the expiry is never later than Cloudflare's.
  const askedAt = Date.now();
  const answer = yield* http.oauthToken(form);
  const body = yield* decoded({ schema: TokenAnswer, answer, doing, code: succeeded(answer) ? "notTheShape" : refusedAs });
  if (body.error !== undefined) {
    const device = form["grant_type"] === DEVICE_GRANT ? DEVICE_ERRORS.get(body.error) : undefined;
    return yield* new CloudflareFailure({ message: `${doing}: Cloudflare answered ${body.error}`, code: device ?? refusedAs });
  }
  if (!succeeded(answer)) return yield* unexpected({ answer, doing, code: refusedAs });
  if (body.access_token === undefined || body.access_token === "" || body.expires_in === undefined || !(body.expires_in > 0)
    || (body.token_type !== undefined && body.token_type.toLowerCase() !== "bearer")) {
    return yield* new CloudflareFailure({ message: `${doing}: Cloudflare's answer isn't a token`, code: "notTheShape" });
  }
  const issued = { accessToken: body.access_token, refreshToken: body.refresh_token ?? null, expiresAt: askedAt + body.expires_in * 1000 };
  if (!isAskedScope(body.scope)) {
    yield* Effect.ignore(Effect.gen(() => endToken({ ...EMPTY, ...issued })));
    return yield* new CloudflareFailure({ message: `${doing}: Cloudflare granted other scopes`, code: "scopesDiffer" });
  }
  return issued;
}

const credentialOf = (token: CloudflareToken, expiresAt: number): Credential => ({
  blob: JSON.stringify(token),
  expiresAt,
  refreshable: token.refreshToken !== null,
});

function* accountsOf(token: CloudflareToken): Effect.fn.Return<ReadonlyArray<{ readonly id: string; readonly name: string }>, CloudflareFailure, CloudflareHttp> {
  const http = yield* CloudflareHttp;
  const doing = "connecting Cloudflare";
  const found: Array<{ readonly id: string; readonly name: string }> = [];
  for (let page = 1; page <= MOST_PAGES; page += 1) {
    const answer = yield* http.api({ token, method: "GET", path: ["accounts"], query: { page: String(page), per_page: String(PER_PAGE) } });
    if (!succeeded(answer)) return yield* unexpected({ answer, doing, code: "cloudflareRefused" });
    const body = yield* decoded({ schema: Accounts, answer, doing, code: "notTheShape" });
    if (!body.success || body.result === undefined) return yield* new CloudflareFailure({ message: REFUSALS.cloudflareRefused, code: "cloudflareRefused" });
    found.push(...body.result);
    const total = body.result_info?.total_pages;
    if ((total !== undefined && page >= total) || body.result.length < PER_PAGE) return found;
  }
  return yield* new CloudflareFailure({ message: REFUSALS.tooManyAccounts, code: "tooManyAccounts" });
}

/** The one account the sign-in sees. Zero or multiple accounts are refused. */
function* accountOf(token: CloudflareToken): Effect.fn.Return<{ readonly id: string; readonly name: string }, CloudflareFailure, CloudflareHttp> {
  const accounts = yield* accountsOf(token);
  const account = accounts[0];
  if (account === undefined || !/^[a-f0-9]{32}$/.test(account.id)) return yield* new CloudflareFailure({ message: REFUSALS.noAccount, code: "noAccount" });
  if (accounts.length !== 1) return yield* new CloudflareFailure({ message: REFUSALS.severalAccounts, code: "severalAccounts" });
  return account;
}

export function* exchange({ blob }: { readonly blob: string }): Effect.fn.Return<
  { readonly credential: Credential; readonly account: { readonly id: string; readonly name: string } },
  CloudflareFailure,
  CloudflareHttp
> {
  const maybeBrought = Schema.decodeUnknownOption(ConnectBlob)(blob);
  if (Option.isNone(maybeBrought)) return yield* new CloudflareFailure({ message: REFUSALS.notASignIn, code: "notASignIn" });
  const issued = yield* askForToken({ form: { grant_type: DEVICE_GRANT, device_code: maybeBrought.value.deviceCode }, refusedAs: "signInRefused" });
  const signedIn: CloudflareToken = { ...EMPTY, accessToken: issued.accessToken, refreshToken: issued.refreshToken };
  // A connection is stored only with its account, so a token whose account can't be settled isn't left behind.
  const account = yield* pipe(
    Effect.gen(() => accountOf(signedIn)),
    Effect.tapError(() => Effect.ignore(Effect.gen(() => endToken(signedIn)))),
  );
  if (signedIn.refreshToken === null) {
    yield* Effect.ignore(Effect.gen(() => endToken(signedIn)));
    return yield* new CloudflareFailure({ message: REFUSALS.noRefreshToken, code: "noRefreshToken" });
  }
  return {
    credential: credentialOf({ ...signedIn, accountId: account.id, accountName: account.name }, issued.expiresAt),
    account: { id: account.id, name: account.name },
  };
}

/**
 * Renews the sign-in with its refresh token. Cloudflare may answer a new refresh token; without one the stored one is
 * kept, as the CLI does.
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/token-exchange.ts#L158-L226
 */
export function* refresh({ blob }: { readonly blob: string }): Effect.fn.Return<Credential, CloudflareFailure, CloudflareHttp> {
  const stored = tokenOf(blob);
  if (stored.refreshToken === null || stored.refreshToken === "") return yield* new CloudflareFailure({ message: REFUSALS.noRefreshToken, code: "noRefreshToken" });
  const issued = yield* askForToken({ form: { grant_type: "refresh_token", refresh_token: stored.refreshToken }, refusedAs: "refreshRefused" });
  return credentialOf({ ...stored, accessToken: issued.accessToken, refreshToken: issued.refreshToken ?? stored.refreshToken }, issued.expiresAt);
}

/**
 * Starts a device sign-in: Cloudflare's page and code for the person to approve, and the device code the component
 * polls with. jive-abstract-connector's device sign-in refuses a page that isn't on Cloudflare's sign-in server.
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/device-flow.ts#L247-L301
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/device-flow.ts#L427-L438
 */
export function* startDevice(): Effect.fn.Return<{
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly verificationUrlComplete: string | null;
  readonly expiresAt: number;
  readonly intervalMs: number;
}, CloudflareFailure, CloudflareHttp> {
  const doing = "starting the Cloudflare sign-in";
  const http = yield* CloudflareHttp;
  const startedAt = Date.now();
  const answer = yield* http.deviceAuthorization([...SCOPES, REFRESH_SCOPE].join(" "));
  if (!succeeded(answer)) return yield* unexpected({ answer, doing });
  const grant = yield* decoded({ schema: DeviceAuthorization, answer, doing });
  const interval = grant.interval ?? DEVICE_INTERVAL_SECONDS;
  const complete = grant.verification_uri_complete;
  if (!DEVICE_CODE.test(grant.device_code) || !USER_CODE.test(grant.user_code)
    || !Number.isSafeInteger(interval) || interval < 1 || interval > 900
    || !Number.isSafeInteger(grant.expires_in) || grant.expires_in < 1 || grant.expires_in > LONGEST_DEVICE_SECONDS) {
    return yield* new CloudflareFailure({ message: "Cloudflare returned an invalid device sign-in" });
  }
  return {
    deviceCode: grant.device_code,
    userCode: grant.user_code,
    verificationUrl: grant.verification_uri,
    // The page with the code already in it, so approving is one click.
    verificationUrlComplete: complete ?? null,
    expiresAt: startedAt + grant.expires_in * 1000,
    intervalMs: interval * 1000,
  };
}

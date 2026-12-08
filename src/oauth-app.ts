/**
 * The OAuth client of Cloudflare's own command line, `cf`, as @cloudflare/workers-auth 0.19.2 publishes it, at
 * cloudflare/workers-sdk b1e0183c6755fc52e9a09739ddf768d582cd4e99. It is a public client: no secret. Cloudflare's consent page names "cf".
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/cf/env.ts#L14
 */
export const OAUTH_CLIENT_ID = "cbca97e7-c331-4cdd-8fd8-e25a451b98bf";

/** Cloudflare's first-party client lists these scopes for account discovery and deployment token creation. */
export const SCOPES: ReadonlyArray<string> = [
  "account:read",
  "account_api_tokens:create",
  "workers-scripts.write",
  "d1.write",
];

/**
 * Asks for a refresh token. The CLI adds it to every sign-in, and Cloudflare doesn't count it among the scopes it grants.
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/device-flow.ts#L254-L259
 */
export const REFRESH_SCOPE = "offline_access";

/**
 * The calls the component makes on Cloudflare's OAuth server: starting a device sign-in, polling and refreshing at the
 * token endpoint, and revoking. `cf auth login` signs in by this device grant by default.
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/env-vars.ts#L55-L104
 * https://github.com/cloudflare/workers-sdk/blob/b1e0183c6755fc52e9a09739ddf768d582cd4e99/packages/workers-auth/src/cf/index.ts#L83
 */
export const AUTH_PATHS = {
  device: "/oauth2/device/auth",
  token: "/oauth2/token",
  revoke: "/oauth2/revoke",
} as const;

export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

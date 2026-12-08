import { Context, type Effect } from "effect";
import type { CloudflareFailure } from "../failure";

/** The sign-in Cloudflare issued through the `cf` CLI's client, and the one account it acts as. */
export interface CloudflareToken {
  readonly accessToken: string;
  /** Only the token endpoint and the revoke endpoint receive it; no call of Cloudflare's API carries it. */
  readonly refreshToken: string | null;
  readonly accountId: string;
  readonly accountName: string;
}

/** A path as segments, each escaped on its own, so no value in one can reach another part of Cloudflare's API. */
export interface ApiRequest {
  readonly token: CloudflareToken;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: ReadonlyArray<string>;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Readonly<Record<string, unknown>>;
}

export interface CloudflareAnswer {
  readonly status: number;
  /** `retry-after`, when Cloudflare answers 429. The address is never requested here. */
  readonly retryAfter: string | null;
  readonly text: string;
}

/**
 * Cloudflare's API v4 and its OAuth server, over HTTPS. Every OAuth request names the `cf` CLI's client and no secret.
 * https://developers.cloudflare.com/api/resources/zones/methods/create/
 * No redirect is followed, so a token reaches only the host a request names.
 */
export interface ICloudflareHttp {
  api(request: ApiRequest): Effect.fn.Return<CloudflareAnswer, CloudflareFailure>;
  /** The token endpoint, with the client id added to `form`. */
  oauthToken(form: Readonly<Record<string, string>>): Effect.fn.Return<CloudflareAnswer, CloudflareFailure>;
  /** Starts a device sign-in for `scope`. */
  deviceAuthorization(scope: string): Effect.fn.Return<CloudflareAnswer, CloudflareFailure>;
  /** Revokes one token (RFC 7009), as `cf auth logout` does with its refresh token. Never the person's other sign-ins to `cf`. */
  revoke(input: { readonly token: string; readonly hint: "refresh_token" | "access_token" }): Effect.fn.Return<CloudflareAnswer, CloudflareFailure>;
}

export class CloudflareHttp extends Context.Service<CloudflareHttp, ICloudflareHttp>()("CloudflareHttp") {}

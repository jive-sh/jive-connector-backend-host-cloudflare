import { Effect, Layer, pipe } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { AUTH_PATHS, OAUTH_CLIENT_ID } from "../../../oauth-app";
import { CloudflareFailure } from "../failure";
import { CloudflareHttp, type ApiRequest, type CloudflareAnswer, type ICloudflareHttp } from "./interface";

const TIMEOUT = "20 seconds";

export interface CloudflareAddresses {
  readonly api: string;
  /** Where the `cf` CLI signs in. */
  readonly auth: string;
}

export const CLOUDFLARE: CloudflareAddresses = { api: "https://api.cloudflare.com/client/v4", auth: "https://dash.cloudflare.com" };

/** An address a token may be sent to: HTTPS, or this machine, where tests serve a fake. */
export const mayReceiveToken = (address: string): boolean => {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1");
};

class CloudflareHttpImpl implements ICloudflareHttp {
  constructor(
    private readonly client: HttpClient.HttpClient,
    private readonly addresses: CloudflareAddresses,
  ) {}

  *api({ token, method, path, query, body }: ApiRequest): Effect.fn.Return<CloudflareAnswer, CloudflareFailure> {
    const address = `${this.addresses.api}/${path.map(encodeURIComponent).join("/")}`;
    const request = pipe(
      HttpClientRequest.make(method)(address),
      HttpClientRequest.setUrlParams(query ?? {}),
      HttpClientRequest.bearerToken(token.accessToken),
    );
    return yield* this.send({
      request: body === undefined ? request : pipe(request, HttpClientRequest.bodyText(JSON.stringify(body), "application/json")),
      named: `${method} /${path.join("/")}`,
    });
  }

  *oauthToken(form: Readonly<Record<string, string>>): Effect.fn.Return<CloudflareAnswer, CloudflareFailure> {
    return yield* this.oauth(AUTH_PATHS.token, form);
  }

  *deviceAuthorization(scope: string): Effect.fn.Return<CloudflareAnswer, CloudflareFailure> {
    return yield* this.oauth(AUTH_PATHS.device, { scope });
  }

  *revoke({ token, hint }: { readonly token: string; readonly hint: "refresh_token" | "access_token" }): Effect.fn.Return<CloudflareAnswer, CloudflareFailure> {
    return yield* this.oauth(AUTH_PATHS.revoke, { token_type_hint: hint, token });
  }

  private *oauth(path: string, form: Readonly<Record<string, string>>): Effect.fn.Return<CloudflareAnswer, CloudflareFailure> {
    return yield* this.send({
      request: pipe(
        HttpClientRequest.post(this.addresses.auth + path),
        HttpClientRequest.bodyUrlParams({ client_id: OAUTH_CLIENT_ID, ...form }),
      ),
      named: `POST ${path}`,
    });
  }

  private *send({ request, named }: { readonly request: HttpClientRequest.HttpClientRequest; readonly named: string }): Effect.fn.Return<CloudflareAnswer, CloudflareFailure> {
    if (!mayReceiveToken(this.addresses.api) || !mayReceiveToken(this.addresses.auth)) {
      return yield* new CloudflareFailure({ message: "Cloudflare's address isn't HTTPS, so nothing was sent" });
    }
    const exchange = Effect.gen({ self: this }, function* () {
      const response = yield* this.client.execute(pipe(
        request,
        HttpClientRequest.setHeaders({ accept: "application/json", "user-agent": "jive-connector" }),
      ));
      return { status: response.status, retryAfter: response.headers["retry-after"] ?? null, text: yield* response.text };
    });
    return yield* pipe(
      exchange,
      Effect.timeout(TIMEOUT),
      // The cause is dropped: an HTTP client's error can print its request, headers and form included.
      Effect.mapError(() => new CloudflareFailure({ message: `Cloudflare didn't answer ${named}` })),
    );
  }
}

export const cloudflareHttpLayer = (addresses: CloudflareAddresses): Layer.Layer<CloudflareHttp> => pipe(
  Layer.effect(CloudflareHttp, Effect.map(HttpClient.HttpClient, (client) => new CloudflareHttpImpl(client, addresses))),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
);

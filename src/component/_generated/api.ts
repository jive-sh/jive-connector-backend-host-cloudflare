/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as cloudflare_answers from "../cloudflare/answers.js";
import type * as cloudflare_failure from "../cloudflare/failure.js";
import type * as cloudflare_http_impl from "../cloudflare/http/impl.js";
import type * as cloudflare_http_interface from "../cloudflare/http/interface.js";
import type * as cloudflare_signIn from "../cloudflare/signIn.js";
import type * as connection from "../connection.js";
import type * as connector from "../connector.js";
import type * as deployments from "../deployments.js";
import type * as deviceSignIn from "../deviceSignIn.js";
import type * as pilot from "../pilot.js";
import type * as pilotShape from "../pilotShape.js";
import type * as servers from "../servers.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import { anyApi, componentsGeneric } from "convex/server";

const fullApi: ApiFromModules<{
  "cloudflare/answers": typeof cloudflare_answers;
  "cloudflare/failure": typeof cloudflare_failure;
  "cloudflare/http/impl": typeof cloudflare_http_impl;
  "cloudflare/http/interface": typeof cloudflare_http_interface;
  "cloudflare/signIn": typeof cloudflare_signIn;
  connection: typeof connection;
  connector: typeof connector;
  deployments: typeof deployments;
  deviceSignIn: typeof deviceSignIn;
  pilot: typeof pilot;
  pilotShape: typeof pilotShape;
  servers: typeof servers;
}> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
> = anyApi as any;

export const components = componentsGeneric() as unknown as {};

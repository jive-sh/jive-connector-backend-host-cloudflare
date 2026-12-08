import { Data } from "effect";

/**
 * Why connecting and refreshing may be refused. The component returns these words and never the failure's own
 * message: that message is built before the component knows the token, so it will not search the message for one.
 * The four device ones are RFC 8628's answers while a person hasn't approved yet, which a caller polls on.
 */
export const REFUSALS = {
  notASignIn: "what the sign-in brought isn't a Cloudflare sign-in",
  pending: "Cloudflare is waiting for the person to approve the sign-in",
  slowDown: "Cloudflare asked for a longer polling interval",
  denied: "the sign-in was declined on Cloudflare's page",
  expired: "the Cloudflare sign-in code expired",
  signInRefused: "Cloudflare refused the sign-in",
  scopesDiffer: "Cloudflare granted other scopes than this connector asks for, so the sign-in was ended",
  noAccount: "the sign-in can see no account",
  severalAccounts: "the sign-in can see more than one account, and a zone spec cannot name which one",
  tooManyAccounts: "the sign-in can see more accounts than this connector reads",
  notTheShape: "Cloudflare's answer isn't in the shape its API documents",
  cloudflareRefused: "Cloudflare refused",
  noRefreshToken: "the sign-in has no refresh token; connect Cloudflare again",
  refreshRefused: "Cloudflare refused to renew the sign-in; connect Cloudflare again",
} satisfies { readonly [key: string]: string };

/** Cloudflare couldn't be reached, or refused. A resource call returns `message`. Connecting and refreshing return `REFUSALS[code]`. Neither carries a credential. */
export class CloudflareFailure extends Data.TaggedError("SystemFailure")<{ readonly message: string; readonly code?: keyof typeof REFUSALS }> {}

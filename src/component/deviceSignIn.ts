import { Effect, Result } from "effect";
import { defineDeviceSignIn, type DeviceSignInAttempt } from "jive-abstract-connector";
import { cloudflareIdentity } from "../identity";
import { api } from "./_generated/api";
import { env } from "./_generated/server";
import { REFUSALS } from "./cloudflare/failure";
import { CLOUDFLARE } from "./cloudflare/http/impl";
import { startDevice } from "./connector";

/** RFC 8628 §3.5: a `slow_down` answer adds five seconds to the interval. */
const SLOW_DOWN_MS = 5_000;
/** The reach the server grants a device sign-in: the whole account, for the one organization that started it. */
const REACH_EVERYTHING = "*";
const ONLY_THE_STARTING_ORGANIZATION = "A Cloudflare sign-in serves only the organization that started it, with all of the account";

/** The refusals a not-yet-approved device code answers, as `connection.connect` words them. */
const connectingFailed = (reason: string): string => `connecting failed: ${reason}`;

/**
 * The `cf` CLI's device sign-in, which Jive's server runs through this component with jive-abstract-connector's shared
 * device sign-in. `begin` asks Cloudflare for a code; `approve` exchanges the sealed device code through the guarded
 * `connection.connect` for the one organization that started the sign-in, so the token first exists inside the component.
 */
export const { start, poll, present, reserve, cancelStart, activate, claim, finishPoll } = defineDeviceSignIn({
  system: cloudflareIdentity.system,
  name: cloudflareIdentity.name,
  // Cloudflare's own sign-in server: the factory refuses a page on any other origin, as the cf CLI does.
  verificationUrl: CLOUDFLARE.auth,
  sealingKey: () => env.CONNECTION_KEY,
  begin: async () => {
    const started = await Effect.runPromise(Effect.result(startDevice()));
    if (Result.isFailure(started)) return null;
    const { verificationUrlComplete, ...grant } = started.success;
    return verificationUrlComplete === null ? grant : { ...grant, verificationUrlComplete };
  },
  approve: async (ctx, { organization, uses, deviceCode }): Promise<DeviceSignInAttempt> => {
    // The server authorizes only the organization that started the sign-in, which the factory bound to it, to all of
    // the account. Anything else it is asked to serve is refused before Cloudflare is asked for a token.
    const only = uses[0];
    if (uses.length !== 1 || only === undefined || only.organization !== organization || only.reach.length !== 1 || only.reach[0] !== REACH_EVERYTHING) {
      return { status: "refused", reason: ONLY_THE_STARTING_ORGANIZATION };
    }
    const answer = await ctx.runAction(api.connection.connect, { organization, reach: [REACH_EVERYTHING], blob: JSON.stringify({ deviceCode }) });
    if (answer.status === "connected") {
      return {
        status: "connected", account: answer.account.name, connectionId: answer.connection,
        ...("previousNotEnded" in answer && typeof answer.previousNotEnded === "string" ? { previousNotEnded: answer.previousNotEnded } : {}),
      };
    }
    switch (answer.reason) {
      case connectingFailed(REFUSALS.pending): return { status: "retry", extraMs: 0 };
      case connectingFailed(REFUSALS.slowDown): return { status: "retry", extraMs: SLOW_DOWN_MS };
      case connectingFailed(REFUSALS.denied): return { status: "denied", reason: REFUSALS.denied };
      case connectingFailed(REFUSALS.expired): return { status: "expired" };
      default: return { status: "refused", reason: answer.reason };
    }
  },
});

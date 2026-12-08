import { Option, Schema, pipe, type Effect } from "effect";
import { CloudflareFailure, type REFUSALS } from "./failure";
import type { CloudflareAnswer } from "./http/interface";

const ErrorBody = Schema.fromJsonString(Schema.Struct({
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
}));
const LONGEST_REASON = 300;

/** Why Cloudflare refused, in its own words when it gave any. */
export const reasonOf = (answer: CloudflareAnswer): string => pipe(
  Schema.decodeUnknownOption(ErrorBody)(answer.text),
  Option.match({
    onNone: () => `Cloudflare answered ${answer.status}`,
    onSome: ({ errors }) => errors?.[0]?.message.slice(0, LONGEST_REASON) ?? `Cloudflare answered ${answer.status}`,
  }),
);

export const succeeded = (answer: CloudflareAnswer): boolean => answer.status >= 200 && answer.status < 300;

/** Gone, or never there. An empty successful list is a separate case: the call worked and named nothing. */
export const isMissing = (answer: CloudflareAnswer): boolean => answer.status === 404;

export const unexpected = ({ answer, doing, code }: { readonly answer: CloudflareAnswer; readonly doing: string; readonly code?: keyof typeof REFUSALS }): CloudflareFailure =>
  new CloudflareFailure({ message: `${doing}: ${reasonOf(answer)} (HTTP ${answer.status})`, code });

/** Reads a body Cloudflare sent, or says it isn't the shape its API documents. */
export function* decoded<S extends Schema.ConstraintDecoder<unknown>>({ schema, answer, doing, code }: {
  readonly schema: S;
  readonly answer: CloudflareAnswer;
  readonly doing: string;
  readonly code?: keyof typeof REFUSALS;
}): Effect.fn.Return<S["Type"], CloudflareFailure> {
  const maybeBody = Schema.decodeUnknownOption(schema)(answer.text);
  if (Option.isNone(maybeBody)) return yield* new CloudflareFailure({ message: `${doing}: Cloudflare's answer isn't in the shape its API documents`, code });
  return maybeBody.value;
}

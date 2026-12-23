/** An open connection is held to the decision that opened it, asked again (ADR-272, decision 5). */
import { HandledError } from "@langwatch/handled-error";

/** The longest one answer lets an open connection go on. */
export const OPEN_ACCESS_MAX_AGE_MS = 120_000;
/** A check that hangs counts as a failed one, which leaves the last answer standing. */
export const OPEN_ACCESS_CHECK_LIMIT_MS = 15_000;

/** A caller the door turned away, as opposed to a door that could not answer. */
export function isHandledRefusal(failure: unknown): failure is HandledError {
  return failure instanceof HandledError && (failure.httpStatus ?? 500) < 500;
}

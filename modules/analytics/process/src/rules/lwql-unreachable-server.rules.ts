import {
  ClickHouseUnavailableError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";

/**
 * Whether a refusal says a pushed server did not answer: undecided, so neither a missing object
 * to fall back from nor a gap in the access model to record.
 */
export function isUnreachableServerRefusal(error: unknown): boolean {
  return (
    error instanceof LangWatchQLUnavailableError &&
    error.reasons.some((reason) => reason instanceof ClickHouseUnavailableError)
  );
}

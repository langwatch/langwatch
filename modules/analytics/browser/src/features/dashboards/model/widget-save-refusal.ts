/**
 * The editor's inline words for a widget save refused for want of a time window: each read's own
 * reason and remedy, as its run would give them (analytics ADR-010). Any other refusal has none,
 * and keeps the board's failure notice.
 */
import { timeRangeRequiredViolationsOf } from "@langwatch/analytics-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

/** What the editor shows for a refused save; undefined when no time window was the reason. */
export function widgetSaveRefusal(error: unknown): string | undefined {
  const handled = readHandledError(error);
  if (handled?.code !== "lwql_not_permitted") return undefined;
  const words = timeRangeRequiredViolationsOf(handled.meta).map(({ message, hint }) =>
    hint === undefined ? message : `${message} ${hint}`,
  );
  return words.length > 0 ? words.join(" ") : undefined;
}

/** Where a refused board write is reported: inline in the editor, or as the board's notice. */
export type WriteFailureRoute = { kind: "inline"; refusal: string } | { kind: "notice" };

/**
 * A refusal for want of a time window goes inline when the write can show it there; any other
 * failure, or a write with nowhere inline to show it, raises the board's failure notice.
 */
export function routeWriteFailure({
  error,
  canShowInline,
}: {
  error: unknown;
  canShowInline: boolean;
}): WriteFailureRoute {
  const refusal = canShowInline ? widgetSaveRefusal(error) : undefined;
  return refusal === undefined ? { kind: "notice" } : { kind: "inline", refusal };
}

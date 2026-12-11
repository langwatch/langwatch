/**
 * The editor's inline words for a widget save refused for want of a time window: each read's own
 * reason and remedy, as its run would give them (analytics ADR-010). Any other refusal has none,
 * and keeps the board's failure notice.
 */
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

/** One `TIME_RANGE_REQUIRED` violation as a sentence and its rewrite; none for anything else. */
function timeRangeWords(violation: unknown): string[] {
  if (typeof violation !== "object" || violation === null) return [];
  const { code, message, hint } = violation as Record<string, unknown>;
  if (code !== "TIME_RANGE_REQUIRED" || typeof message !== "string") return [];
  return [typeof hint === "string" ? `${message} ${hint}` : message];
}

/** What the editor shows for a refused save; undefined when no time window was the reason. */
export function widgetSaveRefusal(error: unknown): string | undefined {
  const handled = readHandledError(error);
  if (handled?.code !== "lwql_not_permitted") return undefined;
  const violations: unknown[] = Array.isArray(handled.meta.violations)
    ? handled.meta.violations
    : [];
  const words = violations.flatMap(timeRangeWords);
  return words.length > 0 ? words.join(" ") : undefined;
}

/**
 * What Langy is told before it lists or tests the draft: what is missing, or what a test runs on
 * and costs, in the sentence the member says yes to. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import type { DraftIssue, MonitorTestQuote } from "@langwatch/monitor-contract/draft";

import { testCostWordsOf, type TestEstimate } from "./online-evaluation-test-range.ts";

/** The matches under Test it, as far as they were read. */
export type ListedMatches<Trace> =
  | Readonly<{ status: "idle" | "loading" | "failed" }>
  | Readonly<{ status: "ready"; traces: readonly Trace[] }>;

type Quoted = Readonly<{
  revision: string;
  name: string;
  /** What still stops a save; only the query's and the judge's stop a test. */
  issues: readonly DraftIssue[];
  /** Why Run is disabled on the page. */
  blockedReason: string | undefined;
  isRunning: boolean;
  /** Whether the matches are still being counted, which the price comes with. */
  isCounting: boolean;
  /** Whether the test reads more than the matches listed. */
  isOverWholeRange: boolean;
  listed: ListedMatches<unknown>;
  noun: string;
  estimate: TestEstimate;
  /** What else the yes is about: the range, the number of examples and the evaluator's version. */
  runsWith: Readonly<Record<string, unknown>>;
}>;

/** Why the matches cannot be read; undefined once they are listed. */
export function unlistedReasonOf(listed: ListedMatches<unknown>): string | undefined {
  if (listed.status === "ready") return undefined;
  if (listed.status === "failed") return "The matching traces could not be read. Try again.";
  if (listed.status === "loading") return "The matching traces are still being read. Ask again.";
  return "The query gives the judge nothing to read yet.";
}

/** What a test costs, as the end of a sentence that says what it runs on. */
function priceWordsOf({ count, estimate }: { count: number; estimate: TestEstimate }): string {
  const { costPerCallUsd, isUnpriced } = estimate;
  if (costPerCallUsd === 0) return " and costs nothing.";
  const cost = testCostWordsOf({ count, costPerCallUsd });
  if (cost !== "") return ` and costs ${cost}.`;
  return isUnpriced
    ? ". The price is not known, and each call is billed as a test."
    : ". The price is not known.";
}

export function testCostSentenceOf({
  count,
  noun,
  estimate,
}: {
  count: number;
  /** What one judged item is, such as "traces". */
  noun: string;
  estimate: TestEstimate;
}): string {
  const items = count === 1 ? noun.replace(/s$/, "") : noun;
  return `It runs on ${count} ${items}${priceWordsOf({ count, estimate })}`;
}

/** Why a test cannot be quoted: Run is disabled, its price is on its way, or nothing is listed. */
function unquotedReasonOf({
  blockedReason,
  isRunning,
  isCounting,
  isOverWholeRange,
  listed,
}: Pick<Quoted, "blockedReason" | "isRunning" | "isCounting" | "isOverWholeRange" | "listed">):
  | string
  | undefined {
  if (blockedReason !== undefined) return blockedReason;
  if (isRunning) return "A test of this draft is already running.";
  if (isOverWholeRange) {
    return "Topics are found over every trace in the range, not the ones listed. The member runs this test.";
  }
  const unlisted = unlistedReasonOf(listed);
  if (unlisted !== undefined) return unlisted;
  return isCounting ? "The price is still being worked out. Ask again." : undefined;
}

/** The name as the card holds it between double quotes, which it may not close itself. */
function quotedNameOf(name: string): string {
  return name.trim().replaceAll(/["\u201c\u201d]/g, "'") || "New online evaluation";
}

export function testQuoteOf({
  revision,
  name,
  issues,
  listed,
  noun,
  estimate,
  runsWith,
  ...standing
}: Quoted): MonitorTestQuote {
  const stops = issues.filter(({ field }) => field === "query" || field === "judge");
  const blocked = (reasons: readonly DraftIssue[]): MonitorTestQuote => ({
    status: "blocked",
    revision,
    issues: [...reasons],
  });
  if (stops.length > 0) return blocked(stops);
  const reason = unquotedReasonOf({ ...standing, listed });
  if (reason !== undefined) return blocked([{ field: "test", message: reason }]);
  const count = listed.status === "ready" ? listed.traces.length : 0;
  if (count === 0) {
    return blocked([{ field: "query", message: `No ${noun} in this range match the query.` }]);
  }
  const cost = testCostSentenceOf({ count, noun, estimate });
  return {
    status: "ready",
    key: JSON.stringify([revision, count, cost, runsWith]),
    name: quotedNameOf(name),
    cost,
  };
}

/**
 * How a daily run's queries ended, from the server's record of the queries its turn's Langy keys
 * ran. The turn's own tool calls only tell whether it tried one the record does not hold.
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { LangyKeyQueryCounts } from "@langwatch/analytics-contract";
import type { InsightRunQueryCounts } from "@langwatch/insight-contract";
import { z } from "zod";

/** The record as the run read it at settlement, or that it could not be read. */
export type RecordedQueries =
  | Readonly<{ kind: "read"; counts: LangyKeyQueryCounts }>
  | Readonly<{ kind: "unreadable" }>;

/** A shell call, or a call Langy re-typed as a `langwatch` command, among a turn's parts. */
const toolCallSchema = z.union([
  z.object({ type: z.string().startsWith("tool-"), input: z.object({ command: z.string() }) }),
  z.object({ type: z.string().startsWith("tool-langwatch.") }),
]);

const NONE_TRIED: InsightRunQueryCounts = { tried: 0, failed: 0, unconfirmed: 0 };
const TRIED_UNCONFIRMED: InsightRunQueryCounts = { ...NONE_TRIED, isTriedUnknown: true };

/**
 * The record when it holds any query. Otherwise a turn whose record could not be read tried
 * queries nobody can confirm, as does one that made a tool call on a board storing a query; a
 * read record holding none on a board that stores none says it ran none, whatever it called.
 */
export function queriesOfRun({
  recorded,
  parts,
  isQueryStored,
}: {
  recorded: RecordedQueries;
  parts: readonly unknown[];
  /** Whether any widget of the board as the run read it stores a query. */
  isQueryStored: boolean;
}): InsightRunQueryCounts {
  if (recorded.kind === "read" && recorded.counts.tried > 0) return recorded.counts;
  if (recorded.kind === "unreadable") return TRIED_UNCONFIRMED;
  if (!isQueryStored) return NONE_TRIED;
  const isTried = parts.some((part) => toolCallSchema.validate(part));
  return isTried ? TRIED_UNCONFIRMED : NONE_TRIED;
}

/** Whether every query the run tried is known to have failed; false when it tried none. */
export function isEveryQueryFailed(queries: InsightRunQueryCounts): boolean {
  return queries.tried > 0 && queries.failed === queries.tried;
}

import {
  insightRunQueryCountsSchema,
  type InsightRunQueryCounts,
} from "@langwatch/insight-contract";
import { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

/**
 * A run's query counts as a row's JSON column holds them, with the run they belong to: a worker
 * that does not write the column leaves it as it was, so counts of another run are none.
 */
const storedRunQueriesSchema = z.object({
  ...insightRunQueryCountsSchema.shape,
  runId: z.string().optional(),
});
type StoredRunQueries = z.infer<typeof storedRunQueriesSchema>;

/** The column's value; a JSON column takes no bare null, so SQL NULL is spelled DbNull. */
export function lastRunQueriesColumn({
  queries,
  runId,
}: {
  queries: InsightRunQueryCounts | null;
  runId: string | null;
}): StoredRunQueries | typeof Prisma.DbNull {
  return queries === null || runId === null ? Prisma.DbNull : { ...queries, runId };
}

/**
 * The counts the column holds for the row's last run; none when they are another run's, or when
 * the column holds what no counts read as, so one malformed row never breaks the board.
 */
export function lastRunQueriesFromColumn({
  stored,
  runId,
}: {
  stored: unknown;
  runId: string | null;
}): { lastRunQueries: InsightRunQueryCounts | null } {
  const parsed = storedRunQueriesSchema.safeParse(stored);
  if (!parsed.success) return { lastRunQueries: null };
  const { runId: ownRunId, ...queries } = parsed.data;
  return { lastRunQueries: ownRunId === runId ? queries : null };
}

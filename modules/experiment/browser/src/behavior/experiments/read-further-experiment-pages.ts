import { readableDate } from "@langwatch/time";

import {
  loadRemainingPages,
  NARROWED_PAGE_SIZE,
  type RemainingPages,
} from "../../model/experiments/experiment-list-pages.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";
import type { experimentApi } from "../experiment-api.ts";

/** The key of a project's later pages; the delete hook edits what is held under it. */
export const narrowedRestKey = (projectId: string) =>
  ["experiments", "narrowed-rest", projectId] as const;

/** Pages read at different times may name an experiment twice: the first copy, the newer, stays. */
export const withoutRepeats = (rows: ExperimentListRow[]): ExperimentListRow[] => {
  const seen = new Set<string>();
  return rows.filter(({ id }) => !seen.has(id) && seen.add(id));
};

type Utils = ReturnType<typeof experimentApi.useUtils>;

/**
 * The pages after the first, one after the other. A read that fails part way keeps the rows an
 * earlier read had shown beyond it (`kept`, asked for then: a row may be deleted meanwhile).
 */
export async function readFurtherExperimentPages({
  utils,
  projectId,
  total,
  kept,
  signal,
}: {
  utils: Utils;
  projectId: string;
  total: number;
  kept: () => ExperimentListRow[];
  signal: AbortSignal;
}): Promise<RemainingPages<ExperimentListRow>> {
  const read = await loadRemainingPages<ExperimentListRow>({
    total,
    signal,
    fetchPage: async (pageOffset) => {
      const page = await utils.experiments.getAllForEvaluationsList.fetch(
        { projectId, pageOffset, pageSize: NARROWED_PAGE_SIZE },
        { staleTime: 0 },
      );
      // The wire types carry dates as text; the list's rows hold dates.
      return page.experiments.map((row) => ({
        ...row,
        createdAt: readableDate(row.createdAt),
        archivedAt: row.archivedAt === null ? null : readableDate(row.archivedAt),
      }));
    },
  });
  return read.failed ? { rows: withoutRepeats([...read.rows, ...kept()]), failed: true } : read;
}

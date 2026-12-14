import { readableDate } from "@langwatch/time";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import {
  loadRemainingPages,
  NARROWED_PAGE_SIZE,
} from "../../model/experiments/experiment-list-pages.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";
import { experimentApi } from "../experiment-api.ts";

/** Pages read at different times may name an experiment twice. */
const withoutRepeats = (rows: ExperimentListRow[]) => [
  ...new Map(rows.map((row) => [row.id, row])).values(),
];

/**
 * The first page of a narrowed list plus the pages after it, read one after the other. The rest
 * is read again only when the first page is (`firstReadAt`), which the list's hints drive, so a
 * hint never reads every page together. Clearing the filter cancels it before its next page.
 */
export function useNarrowedExperiments({
  projectId,
  narrowed,
  first,
}: {
  projectId: string;
  narrowed: boolean;
  first: {
    rows: ExperimentListRow[] | undefined;
    total: number;
    readAt: number | undefined;
    /** The rows are those of an earlier read, kept while this one is on its way. */
    placeholder: boolean;
  };
}): ExperimentListRow[] | undefined {
  const utils = experimentApi.useUtils();
  const query = useQuery({
    queryKey: ["experiments", "narrowed-rest", projectId, first.readAt],
    enabled: narrowed && !first.placeholder && !!first.rows && first.total > NARROWED_PAGE_SIZE,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      loadRemainingPages<ExperimentListRow>({
        total: first.total,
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
      }),
  });
  if (!narrowed || !first.rows) return first.rows;
  return withoutRepeats([...first.rows, ...(query.data ?? [])]);
}

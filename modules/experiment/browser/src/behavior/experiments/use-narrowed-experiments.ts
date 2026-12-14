import { readableDate } from "@langwatch/time";
import { useQuery } from "@tanstack/react-query";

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

export type NarrowedExperiments = {
  rows: ExperimentListRow[] | undefined;
  /** Later pages are still being read: the rows are the matches found so far. */
  loadingMore: boolean;
  /** A later page failed; the rows read before it are kept. */
  failed: boolean;
  /** Reads the pages after the first again. */
  retry: () => void;
};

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
}): NarrowedExperiments {
  const utils = experimentApi.useUtils();
  const query = useQuery<ExperimentListRow[]>({
    queryKey: ["experiments", "narrowed-rest", projectId, narrowed, first.readAt],
    enabled: narrowed && !first.placeholder && !!first.rows && first.total > NARROWED_PAGE_SIZE,
    // Rows held while the next read is on its way are the same project's, never another's.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === projectId ? previous : undefined,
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
  if (!narrowed || !first.rows) {
    return { rows: first.rows, loadingMore: false, failed: false, retry: () => undefined };
  }
  const more = first.total > NARROWED_PAGE_SIZE;
  return {
    rows: withoutRepeats([...first.rows, ...(query.data ?? [])]),
    // The first page is itself held from an earlier read, or the rest is not in yet.
    loadingMore: first.placeholder || (more && !query.isError && query.isFetching),
    failed: more && query.isError && !first.placeholder,
    retry: () => void query.refetch(),
  };
}

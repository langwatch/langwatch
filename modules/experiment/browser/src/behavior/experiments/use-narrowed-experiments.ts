import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import {
  type RemainingPages,
  NARROWED_PAGE_SIZE,
} from "../../model/experiments/experiment-list-pages.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";
import { experimentApi } from "../experiment-api.ts";
import { narrowedRestKey, readFurtherExperimentPages } from "./read-further-experiment-pages.ts";
import { useNarrowedRestLifecycle } from "./use-narrowed-rest-lifecycle.ts";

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
  const queryClient = useQueryClient();
  const key = narrowedRestKey(projectId);
  const more = first.total > NARROWED_PAGE_SIZE;
  const canRead = narrowed && !first.placeholder && !!first.rows && more;
  const query = useQuery<RemainingPages<ExperimentListRow>>({
    queryKey: key,
    enabled: canRead,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      readFurtherExperimentPages({
        utils,
        projectId,
        total: first.total,
        signal,
        kept: queryClient.getQueryData<RemainingPages<ExperimentListRow>>(key)?.rows ?? [],
      }),
  });
  const { refetch } = query;
  const reread = useCallback(() => void refetch(), [refetch]);
  useNarrowedRestLifecycle({ projectId, narrowed, readAt: first.readAt, canRead, reread });
  if (!narrowed || !first.rows) {
    return { rows: first.rows, loadingMore: false, failed: false, retry: () => undefined };
  }
  return {
    rows: withoutRepeats([...first.rows, ...(query.data?.rows ?? [])]),
    // The first page is itself held from an earlier read, or the rest is not in yet.
    loadingMore: first.placeholder || (more && query.isFetching),
    failed: more && !query.isFetching && query.data?.failed === true,
    retry: reread,
  };
}

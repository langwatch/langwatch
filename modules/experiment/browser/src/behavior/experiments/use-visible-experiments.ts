import { useMemo } from "react";

import {
  filterExperiments,
  groupByKind,
  pageOf,
  type ExperimentGroup,
} from "../../model/experiments/experiment-list-filter.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";
import type { ExperimentListControls } from "./use-experiment-list-view.ts";
import { useMinuteClock } from "./use-minute-clock.ts";

/**
 * The rows to draw: every match of an active search, paged here; else the server's page. The page
 * is held inside the last one, so deleting the last row of a page does not leave a blank table.
 */
export function useVisibleExperiments({
  rows,
  controls,
}: {
  rows: ExperimentListRow[] | undefined;
  controls: ExperimentListControls;
}): {
  matching: ExperimentListRow[];
  shown: ExperimentListRow[];
  groups: ExperimentGroup[];
  page: number;
} {
  const { filters, narrowed, grouping, paging } = controls;
  const nowMs = useMinuteClock();
  const matching = useMemo(() => {
    if (!narrowed) return rows ?? [];
    return filterExperiments({ rows: rows ?? [], filters, nowMs });
  }, [rows, filters, narrowed, nowMs]);
  const lastPage = Math.max(1, Math.ceil(matching.length / paging.pageSize));
  const page = Math.min(paging.page, lastPage);
  const shown = narrowed ? pageOf({ rows: matching, page, pageSize: paging.pageSize }) : matching;
  const groups = grouping === "kind" ? groupByKind(shown) : [{ key: "", rows: shown }];
  return { matching, shown, groups, page };
}

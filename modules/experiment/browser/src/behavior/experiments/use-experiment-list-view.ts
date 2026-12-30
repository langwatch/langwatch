import { useState } from "react";

import {
  isNarrowed,
  NO_FILTERS,
  type ListFilters,
  type ListGrouping,
} from "../../model/experiments/experiment-list-filter.ts";

/**
 * What the person narrowed the list to, how it is grouped and which groups are folded away. The
 * page size is the list's own (`pageSize`), so narrowing keeps the size the person chose.
 */
export function useExperimentListControls({
  pageSize,
  onPageSizeChange,
}: {
  pageSize: number;
  onPageSizeChange: (pageSize: number) => void;
}) {
  const [filters, setFilters] = useState<ListFilters>(NO_FILTERS);
  const [grouping, setGrouping] = useState<ListGrouping>("none");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  return {
    filters,
    narrowed: isNarrowed(filters),
    changeFilters: (next: ListFilters) => {
      setFilters(next);
      setPage(1);
    },
    grouping,
    setGrouping,
    collapsed,
    toggleGroup: (key: string) =>
      setCollapsed((keys) =>
        keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key],
      ),
    paging: { page, pageSize },
    goToPage: setPage,
    changePageSize: (size: number) => {
      setPage(1);
      onPageSizeChange(size);
    },
  };
}

export type ExperimentListControls = ReturnType<typeof useExperimentListControls>;

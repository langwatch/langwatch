import { Pagination } from "@langwatch/design-system/pagination";

import type { ExperimentListControls } from "../../../behavior/experiments/use-experiment-list-view.ts";
import { PAGE_SIZE_OPTIONS } from "../../elements/navigation-footer.tsx";

/** Paging over the matches of an active search: they are all here, so the page is cut here. */
export function FilteredPagination({
  controls,
  page,
  total,
  visible,
  isLoading,
  partial = false,
}: {
  controls: ExperimentListControls;
  /** The page being shown, kept inside the last one. */
  page: number;
  total: number;
  visible: number;
  isLoading: boolean;
  /** More matches may still arrive: the count reads "so far". */
  partial?: boolean;
}) {
  return (
    <Pagination
      page={page}
      pageSize={controls.paging.pageSize}
      totalCount={total}
      visibleCount={visible}
      unitLabel={partial ? "experiments so far" : "experiments"}
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      isLoading={isLoading}
      onPageChange={controls.goToPage}
      onPageSizeChange={controls.changePageSize}
    />
  );
}

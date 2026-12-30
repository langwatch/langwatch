import type { DashboardSidebar, DashboardSidebarPlacement } from "@langwatch/dashboard-contract";

/** A product sidebar a placement is stored on; Dashboards stars stay in DashboardFavourite. */
export type ProductSidebar = Exclude<DashboardSidebar, { area: "dashboards" }>;

/** One stored placement of a board on one of the member's product sidebars. */
export type SidebarPlacementRow = Readonly<{
  sidebar: ProductSidebar;
  dashboardId: string;
  placement: DashboardSidebarPlacement;
}>;

const LLM_OPS_PREFIX = "llm-ops:";

/**
 * The stored sidebar column: the product, and for LLM Ops the project, as `llm-ops:<id>`, so a
 * per-project sidebar needs no new column (ADR-003, Revisions, storage).
 */
export function sidebarColumnOf(sidebar: ProductSidebar): string {
  return sidebar.area === "llm-ops" ? `${LLM_OPS_PREFIX}${sidebar.projectId}` : sidebar.area;
}

/** The stored rows this build reads, in their order; one it cannot read is skipped. */
export function sidebarPlacementRows(
  rows: readonly Readonly<{ column: string; dashboardId: string; placement: string }>[],
): SidebarPlacementRow[] {
  return rows.flatMap(({ column, dashboardId, placement }): SidebarPlacementRow[] => {
    if (placement !== "added" && placement !== "removed") return [];
    if (column.startsWith(LLM_OPS_PREFIX) && column.length > LLM_OPS_PREFIX.length) {
      const projectId = column.slice(LLM_OPS_PREFIX.length);
      return [{ sidebar: { area: "llm-ops", projectId }, dashboardId, placement }];
    }
    if (column === "me" || column === "gateway" || column === "governance") {
      return [{ sidebar: { area: column }, dashboardId, placement }];
    }
    return [];
  });
}

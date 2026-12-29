/**
 * A board opened at another project's address, run in my own personal project where that is the
 * one that stores it, so sharing it never switches its data (ADR-003, R12). Every other board,
 * and one reading the organization (Gateway, Governance), runs in the project in view.
 */

import type { DashboardProduct } from "@langwatch/dashboard-contract";
import type { ReactNode } from "react";

import { InProject } from "../../../../behavior/in-project.tsx";
import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useSavedDashboards } from "../../behavior/use-saved-dashboards.ts";

/** The homes whose boards read one project; with no product, a board says itself which one. */
const PROJECT_DATA_HOMES: readonly DashboardProduct[] = ["llm-ops", "me"];

export function InBoardOwnProject({ children }: { children: ReactNode }) {
  const { dashboardId } = useAnalyticsHost().route().params;
  const { organizationBoards } = useSavedDashboards();
  const board = organizationBoards.find(({ id }) => id === dashboardId);
  const owner = board?.ownerProject;
  if (!board || !owner?.isOwnPersonal || !PROJECT_DATA_HOMES.includes(board.homeProduct)) {
    return <>{children}</>;
  }
  return <InProject project={owner}>{children}</InProject>;
}

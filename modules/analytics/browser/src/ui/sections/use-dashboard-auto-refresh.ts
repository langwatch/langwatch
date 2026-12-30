/**
 * Epoch ms of the dashboard's last scheduled refresh, or undefined before the first. Widgets
 * read it through {@link useDashboardRefreshedAt}; the schedule is
 * `behavior/use-dashboard-auto-refresh.ts`.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */

import { createContext, createElement, type ReactNode, useContext } from "react";

import { DashboardRefreshNowsContext } from "../../behavior/use-dashboard-auto-refresh.ts";

export const DashboardRefreshedAtContext = createContext<number | undefined>(undefined);

export const useDashboardRefreshedAt = () => useContext(DashboardRefreshedAtContext);

/** Hands a board's refresh clock and the member's Refresh now count to the widgets under it. */
export function DashboardRefreshProvider({
  refreshedAt,
  refreshNows,
  children,
}: {
  refreshedAt: number | undefined;
  refreshNows: number;
  children: ReactNode;
}) {
  return createElement(
    DashboardRefreshedAtContext.Provider,
    { value: refreshedAt },
    createElement(DashboardRefreshNowsContext.Provider, { value: refreshNows }, children),
  );
}

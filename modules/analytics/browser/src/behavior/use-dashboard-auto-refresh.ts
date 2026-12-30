/**
 * Dashboard auto-refresh: the member's pick, as the `refetchInterval` the dashboard's reads poll
 * on (React Query pauses it in a hidden tab). `refreshedAt` moves on each poll, and on
 * `refreshNow`, for widgets that run through a mutation or a frame instead of a read.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */

import { defineSlice } from "@langwatch/browser-host/global-store";
import { nowInstant } from "@langwatch/time";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState } from "react";

export const DASHBOARD_AUTO_REFRESH_OPTIONS = ["off", "1m", "5m"] as const;
export type DashboardAutoRefreshOption = (typeof DASHBOARD_AUTO_REFRESH_OPTIONS)[number];

export const DASHBOARD_AUTO_REFRESH_LABEL: Record<DashboardAutoRefreshOption, string> = {
  off: "Off",
  "1m": "Every minute",
  "5m": "Every 5 minutes",
};

export const DASHBOARD_AUTO_REFRESH_MS: Record<DashboardAutoRefreshOption, number | null> = {
  off: null,
  "1m": 60_000,
  "5m": 300_000,
};

/** Off until the member picks an interval: a board reads once, and Refresh now re-reads it. */
export const DASHBOARD_AUTO_REFRESH_DEFAULT: DashboardAutoRefreshOption = "off";

type DashboardAutoRefreshState = {
  option: DashboardAutoRefreshOption;
  setOption: (option: DashboardAutoRefreshOption) => void;
};

/** The member's pick, kept per signed-in reader and forgotten at sign-out. */
const useDashboardAutoRefreshStore = defineSlice<DashboardAutoRefreshState>({
  name: "analytics:dashboard-refresh",
  create: (set) => ({
    option: DASHBOARD_AUTO_REFRESH_DEFAULT,
    setOption: (option) => set({ option }),
  }),
  persist: {
    key: "langwatch.dashboard.autoRefresh",
    partialize: ({ option }) => ({ option }),
  },
});

/** The member's chosen poll interval in ms, or false. Reads under a dashboard take it from here. */
export const DashboardRefetchIntervalContext = createContext<number | false>(false);

export const useDashboardRefetchInterval = () => useContext(DashboardRefetchIntervalContext);

/** How many times the member clicked Refresh now; a paused widget runs again on each. */
export const DashboardRefreshNowsContext = createContext(0);

/** Calls `onRefreshNow` in the render that sees a new Refresh now click. */
export function useOnRefreshNow({ onRefreshNow }: { onRefreshNow: () => void }) {
  const refreshNows = useContext(DashboardRefreshNowsContext);
  const [seen, setSeen] = useState(refreshNows);
  if (refreshNows !== seen) {
    setSeen(refreshNows);
    onRefreshNow();
  }
}

const DASHBOARD_REFRESH_CLOCK_KEY = ["analytics", "dashboard-refresh-clock"];

function optionInForce({
  live,
  ended,
  picked,
}: {
  live: boolean;
  ended: boolean;
  picked: DashboardAutoRefreshOption;
}): DashboardAutoRefreshOption {
  if (live) return "1m";
  if (ended) return "off";
  return picked;
}

/**
 * With `live`, polls every minute whatever the member picked; with `ended` (a window that is
 * over), never polls. Neither changes the member's pick.
 */
export function useDashboardAutoRefresh({
  live = false,
  ended = false,
}: { live?: boolean; ended?: boolean } = {}) {
  const picked = useDashboardAutoRefreshStore((state) => state.option);
  const option = optionInForce({ live, ended, picked });
  const setOption = useDashboardAutoRefreshStore((state) => state.setOption);
  const refetchInterval: number | false = DASHBOARD_AUTO_REFRESH_MS[option] ?? false;

  // The first answer is 0 so widgets see no refresh until the first poll after mount. It reads
  // the cache, not a render ref: the React Compiler made a ref counter answer a time at mount.
  const queryClient = useQueryClient();
  const clock = useQuery({
    queryKey: DASHBOARD_REFRESH_CLOCK_KEY,
    queryFn: ({ client, queryKey }) =>
      client.getQueryData(queryKey) === undefined ? 0 : nowInstant().epochMilliseconds,
    enabled: refetchInterval !== false,
    refetchInterval,
    gcTime: 0,
  });
  const refreshedAt = clock.data ? clock.data : undefined;
  // Counts the member's own refreshes: a widget paused after memory refusals runs again on one.
  const [refreshNows, setRefreshNows] = useState(0);

  /** Moves `refreshedAt` now, so every widget re-runs, whatever the interval is. */
  const refreshNow = () => {
    // With polling off the clock never ran, so seed it: the refetch then answers a time.
    if (queryClient.getQueryData(DASHBOARD_REFRESH_CLOCK_KEY) === undefined) {
      queryClient.setQueryData(DASHBOARD_REFRESH_CLOCK_KEY, 0);
    }
    // Counted once the new time has landed, so a paused widget resumes on it and runs once.
    void clock.refetch().then(() => setRefreshNows((count) => count + 1));
  };

  return { option, setOption, refetchInterval, refreshedAt, refreshNow, refreshNows };
}

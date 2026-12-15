/**
 * Dashboard auto-refresh: the member's pick, as the `refetchInterval` the dashboard's reads poll
 * on (React Query pauses it in a hidden tab). `refreshedAt` moves on each poll, and on
 * `refreshNow`, for widgets that run through a mutation or a frame instead of a read.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */

import { defineSlice } from "@langwatch/browser-host/global-store";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { nowInstant } from "@langwatch/time";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState } from "react";

import { nextMemoryRefusals } from "../model/dashboard-widget/widget-refresh-pause.ts";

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

/**
 * The inputs a widget runs with: the live ones, or, while it is paused after memory refusals, the
 * ones it last ran with, so nothing tells it of a later refresh (`widget-refresh-pause.ts`).
 */
export function useRefreshHold<T>({ live }: { live: T }) {
  const [held, setHeld] = useState<T | null>(null);

  /** Holds the live inputs when the widget pauses and lets go when it resumes. */
  const sync = ({ paused }: { paused: boolean }) => {
    if (paused && held === null) setHeld(live);
    if (!paused && held !== null) setHeld(null);
  };

  return { followed: held ?? live, sync };
}

interface ReadOutcome {
  readonly error: unknown;
  readonly errorUpdatedAt?: number | undefined;
  readonly dataUpdatedAt?: number | undefined;
}

/**
 * One polled read's memory refusals in a row, from React Query's update stamps: a newer memory
 * refusal adds one; a newer answer, another failure or a new query (stamps going back) starts over.
 */
export function useMemoryRefusalStreak() {
  const [streak, setStreak] = useState({ settledAt: 0, refusals: 0 });

  /** Counts the read's latest outcome, once; call it each render with the query's state. */
  const note = ({ error, errorUpdatedAt = 0, dataUpdatedAt = 0 }: ReadOutcome) => {
    const settledAt = Math.max(errorUpdatedAt, dataUpdatedAt);
    if (settledAt === streak.settledAt) return;
    const failed = errorUpdatedAt > dataUpdatedAt;
    const refusals =
      settledAt < streak.settledAt
        ? 0
        : nextMemoryRefusals({
            refusals: streak.refusals,
            code: failed ? (readHandledError(error)?.code ?? "unknown") : null,
          });
    setStreak({ settledAt, refusals });
  };

  return { refusals: streak.refusals, note };
}

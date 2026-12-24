/** @vitest-environment jsdom */

/**
 * The dashboard's refresh schedule: the chosen interval becomes the refetchInterval the reads
 * poll on, refreshedAt moves on each poll after the first, and the choice is persisted.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */

import { clearReaderUiStorage, setUiStorageReader } from "@langwatch/browser-host/storage";
import {
  environmentManager,
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DASHBOARD_AUTO_REFRESH_MS,
  useDashboardAutoRefresh,
} from "../use-dashboard-auto-refresh.ts";

const MINUTE = DASHBOARD_AUTO_REFRESH_MS["1m"] as number;

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function renderAutoRefresh({ live = false }: { live?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(() => useDashboardAutoRefresh({ live }), { wrapper });
  return { ...rendered, client };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // Polling needs a client that is not "server" and a focused tab; pin both for jsdom.
  environmentManager.setIsServer(() => false);
  focusManager.setFocused(true);
  window.localStorage.clear();
  setUiStorageReader("reader-1");
});

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  clearReaderUiStorage();
});

/** A member who picked every minute, on a fresh mount. */
function renderEveryMinute() {
  const picked = renderAutoRefresh();
  act(() => picked.result.current.setOption("1m"));
  picked.unmount();
  return renderAutoRefresh();
}

describe("given a member who never picked an interval", () => {
  /** @scenario "Auto-refresh is off until the member picks an interval" */
  it("reads once and schedules no refresh", async () => {
    act(() => clearReaderUiStorage());
    const { result } = renderAutoRefresh();

    expect(result.current.option).toBe("off");
    expect(result.current.refetchInterval).toBe(false);
    await advance(MINUTE * 5);
    expect(result.current.refreshedAt).toBeUndefined();
  });
});

describe("given auto-refresh is set to every minute", () => {
  describe("when a minute passes", () => {
    /** @scenario "Every chart on the dashboard refreshes on a schedule" */
    it("polls on that interval and moves refreshedAt on each poll after the first", async () => {
      const { result, client } = renderEveryMinute();
      expect(result.current.option).toBe("1m");
      expect(result.current.refetchInterval).toBe(MINUTE);
      await waitFor(() => {
        expect(client.getQueryData(["analytics", "dashboard-refresh-clock"])).toBe(0);
      });
      expect(result.current.refreshedAt).toBeUndefined();

      await advance(MINUTE);
      const first = result.current.refreshedAt;
      expect(first).toBeTypeOf("number");

      await advance(MINUTE);
      expect(result.current.refreshedAt).not.toBe(first);
    });
  });
});

describe("given auto-refresh is set to every minute and the tab is hidden for several minutes", () => {
  describe("when the tab becomes visible again", () => {
    /** @scenario "Auto-refresh pauses while the tab is hidden and catches up on return" */
    it("runs no refresh while hidden and refreshes immediately on return", async () => {
      const { result, client } = renderEveryMinute();
      await waitFor(() => {
        expect(client.getQueryData(["analytics", "dashboard-refresh-clock"])).toBe(0);
      });

      act(() => focusManager.setFocused(false));
      await advance(5 * MINUTE);
      expect(client.getQueryData(["analytics", "dashboard-refresh-clock"])).toBe(0);
      expect(result.current.refreshedAt).toBeUndefined();

      act(() => focusManager.setFocused(true));
      await waitFor(() => {
        expect(result.current.refreshedAt).toBeTypeOf("number");
      });
    });
  });
});

describe("given the member changes the interval", () => {
  describe("when the choice is made and the widget remounts", () => {
    /** @scenario "The auto-refresh choice is remembered" */
    it("remembers the choice across mounts and stops polling when set to off", async () => {
      const first = renderAutoRefresh();
      act(() => first.result.current.setOption("5m"));
      first.unmount();

      const second = renderAutoRefresh();
      expect(second.result.current.option).toBe("5m");
      expect(second.result.current.refetchInterval).toBe(DASHBOARD_AUTO_REFRESH_MS["5m"]);

      act(() => second.result.current.setOption("off"));
      expect(second.result.current.refetchInterval).toBe(false);
      await advance(MINUTE * 10);
      expect(second.result.current.refreshedAt).toBeUndefined();
    });
  });

  describe("when the board is Live", () => {
    /** @scenario "AC19c Live is the last hour, rolling, refreshed every minute" */
    it("polls every minute without changing the member's own choice", () => {
      const first = renderAutoRefresh();
      act(() => first.result.current.setOption("off"));
      first.unmount();

      const live = renderAutoRefresh({ live: true });
      expect(live.result.current.option).toBe("1m");
      expect(live.result.current.refetchInterval).toBe(MINUTE);
      live.unmount();

      expect(renderAutoRefresh().result.current.option).toBe("off");
    });
  });

  describe("when the member clicks Refresh now", () => {
    /** @scenario "A paused widget runs again when the member asks" */
    it("counts each click, so a paused widget can tell it from a scheduled refresh", async () => {
      const { result } = renderAutoRefresh();
      expect(result.current.refreshNows).toBe(0);

      act(() => result.current.refreshNow());
      await waitFor(() => expect(result.current.refreshNows).toBe(1));
      act(() => result.current.refreshNow());
      await waitFor(() => expect(result.current.refreshNows).toBe(2));
    });

    /** @scenario "A paused widget runs again when the member asks" */
    it("counts the click only once the new refresh time has landed", async () => {
      const renders: { refreshedAt: number | undefined; refreshNows: number }[] = [];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(
        () => {
          const autoRefresh = useDashboardAutoRefresh();
          renders.push({
            refreshedAt: autoRefresh.refreshedAt,
            refreshNows: autoRefresh.refreshNows,
          });
          return autoRefresh;
        },
        { wrapper },
      );

      act(() => result.current.refreshNow());
      await waitFor(() => expect(result.current.refreshNows).toBe(1));

      const counted = renders.filter(({ refreshNows }) => refreshNows === 1);
      expect(counted.every(({ refreshedAt }) => typeof refreshedAt === "number")).toBe(true);
    });
  });

  describe("when the member signs out", () => {
    it("forgets the choice and falls back to off", () => {
      const first = renderAutoRefresh();
      act(() => first.result.current.setOption("5m"));
      first.unmount();

      act(() => clearReaderUiStorage());

      const second = renderAutoRefresh();
      expect(second.result.current.option).toBe("off");
    });
  });
});

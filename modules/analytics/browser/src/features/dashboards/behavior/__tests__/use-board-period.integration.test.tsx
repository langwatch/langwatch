/**
 * @vitest-environment jsdom
 * A custom range lives in the address beside the presets; with no range, the remembered preset.
 * @see modules/dashboard/specs/dashboards-v2.feature
 */
import {
  clearReaderUiStorage,
  readerUiStorage,
  setUiStorageReader,
} from "@langwatch/browser-host/storage";
import { cleanup } from "@testing-library/react";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useDashboardAutoRefresh } from "../../../../behavior/use-dashboard-auto-refresh.ts";
import type { AnalyticsRouteReading } from "../../../../model/analytics-host.ts";
import { StubAnalyticsHost } from "../../../../testing.tsx";
import {
  NO_PROCEDURES,
  renderDashboards,
} from "../../__tests__/render-dashboards.test-helpers.tsx";
import { useBoardPeriod } from "../use-board-period.ts";

afterEach(cleanup);

const FROM = Date.UTC(2026, 9, 1, 8);
const TO = Date.UTC(2026, 9, 3, 18);

function mount(route: AnalyticsRouteReading) {
  const latest: { current?: ReturnType<typeof useBoardPeriod> } = {};
  let bump: () => void = () => void 0;
  function Probe() {
    const [, setTick] = useState(0);
    bump = () => setTick((tick) => tick + 1);
    latest.current = useBoardPeriod();
    return null;
  }
  const host = new StubAnalyticsHost({ flags: { release_dashboards: true }, route });
  renderDashboards({ element: <Probe />, host, answer: NO_PROCEDURES });
  return { latest: () => latest.current!, host, rerender: () => act(() => bump()) };
}

describe("given a member picking a custom range", () => {
  /** @scenario "AC19e A custom range reads a fixed window from a start to an end" */
  it("writes the window to the address and keeps the rest of it", () => {
    const { latest, host } = mount({ params: {}, query: { range: "7d", grain: "1d", tab: "x" } });

    act(() => latest().setCustom({ from: FROM, to: TO }));

    expect(host.queries.at(-1)).toEqual({
      range: "custom",
      from: "2026-10-01T08:00:00Z",
      to: "2026-10-03T18:00:00Z",
      grain: "1d",
      tab: "x",
    });
  });

  /** @scenario "AC19e A custom range reads a fixed window from a start to an end" */
  it("reads every widget over exactly the window an address names", () => {
    const { latest } = mount({
      params: {},
      query: { range: "custom", from: "2026-10-01T08:00:00Z", to: "2026-10-03T18:00:00Z" },
    });

    expect(latest().range).toBe("custom");
    expect(latest().period).toEqual({
      periodStart: FROM,
      periodEnd: TO,
      granularitySeconds: 86_400,
    });
    expect(latest().refreshApplies).toBe(false);
  });

  /** @scenario "AC19e A custom range reads a fixed window from a start to an end" */
  it("drops the window from the address when a preset is picked again", () => {
    const { latest, host } = mount({
      params: {},
      query: { range: "custom", from: "2026-10-01T08:00:00Z", to: "2026-10-03T18:00:00Z" },
    });

    act(() => latest().setRange("24h"));

    expect(host.queries.at(-1)).toEqual({ range: "24h" });
  });

  /** @scenario "AC19e A custom range reads a fixed window from a start to an end" */
  it("sets a grain the window cannot carry back to auto", () => {
    const { latest, host } = mount({ params: {}, query: { range: "1h", grain: "1m" } });

    act(() => latest().setCustom({ from: FROM, to: FROM + 30 * 86_400_000 }));

    expect(host.queries.at(-1)).toMatchObject({ range: "custom", grain: "auto" });
  });
});

type Board = ReturnType<typeof useBoardPeriod>;

/** Picks on a board with no range in the address, then opens a board again on `query`. */
function revisit({
  pick,
  query,
}: {
  pick: (board: Board) => void;
  query: Record<string, string>;
}): Board {
  const { latest } = mount({ params: {}, query: {} });
  act(() => pick(latest()));
  cleanup();
  return mount({ params: {}, query }).latest();
}

function storedKeys(): string[] {
  return Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)!);
}

describe("given a signed-out member who picked a range", () => {
  beforeEach(() => setUiStorageReader(undefined));
  afterEach(() => window.localStorage.clear());

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it("opens the next board on 30 days and stores nothing", () => {
    const board = revisit({ pick: (first) => first.setRange("7d"), query: {} });

    expect(board.range).toBe("30d");
    expect(storedKeys().filter((key) => key.endsWith("langwatch.dashboard.range"))).toEqual([]);
  });
});

describe("given a signed-in member who picked a range before", () => {
  beforeEach(() => setUiStorageReader("reader-1"));
  afterEach(() => {
    clearReaderUiStorage();
    window.localStorage.clear();
  });

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it.each(["custom", "bogus"])("reads 30 days over a stored %s", (stored) => {
    readerUiStorage.setItem("langwatch.dashboard.range", stored);

    const { latest } = mount({ params: {}, query: {} });

    expect(latest().range).toBe("30d");
  });

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it("opens a board with no range in the address on the preset picked last", () => {
    const board = revisit({ pick: (first) => first.setRange("7d"), query: {} });

    expect(board.range).toBe("7d");
  });

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it("reads a range in the address over the remembered one", () => {
    const board = revisit({ pick: (first) => first.setRange("7d"), query: { range: "24h" } });

    expect(board.range).toBe("24h");
  });

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it("follows the signed-in member without a remount", () => {
    readerUiStorage.setItem("langwatch.dashboard.range", "7d");
    setUiStorageReader("reader-2");
    readerUiStorage.setItem("langwatch.dashboard.range", "24h");
    setUiStorageReader("reader-1");
    const { latest } = mount({ params: {}, query: {} });
    expect(latest().range).toBe("7d");

    act(() => setUiStorageReader("reader-2"));
    expect(latest().range).toBe("24h");

    act(() => setUiStorageReader(undefined));
    expect(latest().range).toBe("30d");
  });

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it("keeps its range when another tab saves one, until a reload", () => {
    readerUiStorage.setItem("langwatch.dashboard.range", "7d");
    const { latest, rerender } = mount({ params: {}, query: {} });

    readerUiStorage.setItem("langwatch.dashboard.range", "24h");
    rerender();

    expect(latest().range).toBe("7d");
  });

  /** @scenario "AC19h The board remembers the last preset range the member picked" */
  it("does not remember a custom range, so the preset picked before it still holds", () => {
    const board = revisit({
      pick: (first) => {
        first.setRange("7d");
        first.setCustom({ from: FROM, to: TO });
      },
      query: {},
    });

    expect(board.range).toBe("7d");
  });
});

/** A host whose writes the router has not drawn yet: the address now is the last one written. */
class UndrawnWritesHost extends StubAnalyticsHost {
  override addressNow(): AnalyticsRouteReading {
    const drawn = this.route();
    return { params: drawn.params, query: this.lastQuery ?? drawn.query };
  }
}

describe("given a grain picked and a range picked before the board draws again", () => {
  /** @scenario "AC19b A grain that does not fit the range cannot be picked" */
  it("sets the grain just picked back to auto for Live", () => {
    const latest: { current?: ReturnType<typeof useBoardPeriod> } = {};
    function Probe() {
      latest.current = useBoardPeriod();
      return null;
    }
    const route = { params: {}, query: { range: "24h", grain: "auto" } };
    const host = new UndrawnWritesHost({ flags: { release_dashboards: true }, route });
    renderDashboards({ element: <Probe />, host, answer: NO_PROCEDURES });
    const { setGrain, setRange } = latest.current!;

    act(() => {
      setGrain("1h");
      setRange("live");
    });

    expect(host.queries.at(-1)).toEqual({ range: "live", grain: "auto" });
  });
});

describe("given a board on a custom range that has ended", () => {
  /** @scenario "AC19f Refresh does not apply to a custom range that has ended" */
  it("does not poll, and keeps the member's pick for the next range", () => {
    const latest: {
      current?: ReturnType<typeof useDashboardAutoRefresh>;
      end?: (ended: boolean) => void;
    } = {};
    function Probe() {
      const [ended, setEnded] = useState(false);
      latest.end = setEnded;
      latest.current = useDashboardAutoRefresh({ ended });
      return null;
    }
    const host = new StubAnalyticsHost({ flags: { release_dashboards: true } });
    renderDashboards({ element: <Probe />, host, answer: NO_PROCEDURES });
    act(() => latest.current!.setOption("5m"));
    expect(latest.current!.refetchInterval).toBe(300_000);

    act(() => latest.end!(true));
    expect(latest.current!.option).toBe("off");
    expect(latest.current!.refetchInterval).toBe(false);

    act(() => latest.end!(false));
    expect(latest.current!.option).toBe("5m");
  });
});

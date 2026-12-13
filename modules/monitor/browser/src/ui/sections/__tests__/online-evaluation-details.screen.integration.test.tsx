/**
 * @vitest-environment jsdom
 *
 * Tests an online evaluation's details page: the Results tab over the window the viewer picks,
 * its chart, label share, score spread and versions, and the pages it shows when it cannot.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */

import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const DAY = 24 * 60 * 60 * 1000;
const DAY_ONE = Date.UTC(2026, 11, 7, 23, 0);

const { state, calls } = vi.hoisted(() => ({
  state: {
    monitor: null as Record<string, unknown> | null,
    monitorError: null as unknown,
    results: null as Record<string, unknown> | null,
    resultsError: null as unknown,
    experiments: [] as { id: string; slug: string; workbenchState: unknown }[],
  },
  calls: {
    resultsQuery: vi.fn(),
    toggle: vi.fn(),
    invalidated: vi.fn(),
    monitorRefetch: vi.fn(),
    resultsRefetch: vi.fn(),
  },
}));

const invalidator = (name: string) => ({
  invalidate: (input?: unknown) => calls.invalidated(name, input),
});

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: {
    useUtils: () => ({
      monitors: {
        getAllForProject: invalidator("getAllForProject"),
        getById: invalidator("getById"),
      },
      evaluations: { listOnlineEvaluationSummaries: invalidator("listOnlineEvaluationSummaries") },
    }),
    monitors: {
      getById: {
        useQuery: () => ({
          data: state.monitor ?? undefined,
          error: state.monitorError,
          isError: !!state.monitorError,
          refetch: calls.monitorRefetch,
        }),
      },
      toggle: {
        useMutation: (options: { onSuccess: (result: unknown, input: unknown) => void }) => ({
          mutate: (input: unknown) => {
            calls.toggle(input);
            options.onSuccess(undefined, input);
          },
        }),
      },
    },
    experiments: {
      getAllByProjectId: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? state.experiments : undefined,
        }),
      },
    },
    evaluations: {
      getOnlineEvaluationResults: {
        useQuery: (input: unknown, options: { enabled: boolean }) => {
          if (options.enabled) calls.resultsQuery(input);
          return {
            data: options.enabled && !state.resultsError ? state.results : undefined,
            error: options.enabled ? state.resultsError : null,
            isError: options.enabled && !!state.resultsError,
            isLoading: false,
            refetch: calls.resultsRefetch,
          };
        },
      },
    },
  },
}));

const totals = (overrides: Record<string, unknown> = {}) => ({
  runs: 0,
  errors: 0,
  skipped: 0,
  passed: 0,
  passCount: 0,
  passRate: null,
  scoreCount: 0,
  meanScore: null,
  labels: [],
  costUsd: null,
  ...overrides,
});

const point = (at: number, overrides: Record<string, unknown> = {}) => ({
  ...totals(overrides),
  start: DAY_ONE + at * DAY,
});

const passFail = (runs: number, passed: number, costUsd: number | null) =>
  totals({ runs, passCount: runs, passed, passRate: passed / runs, costUsd });

/** Version 7 ran the first three days, version 8 the last four. */
function versionedResults(overrides: Record<string, unknown> = {}) {
  const days = [0, 1, 2, 3, 4, 5, 6];
  return {
    monitorId: "mon_judge",
    window: {
      start: DAY_ONE,
      end: DAY_ONE + 7 * DAY,
      timeZone: "Europe/Amsterdam",
      granularity: "day",
    },
    metric: "pass_rate",
    totals: passFail(140, 119, 2.8),
    series: days.map((at) => point(at, passFail(20, at < 3 ? 19 : 16, 0.4))),
    versions: [
      {
        version: 7,
        firstRunAt: DAY_ONE + 3600_000,
        lastRunAt: DAY_ONE + 2 * DAY + 3600_000,
        totals: passFail(60, 57, 1.2),
        series: days.slice(0, 3).map((at) => point(at, passFail(20, 19, 0.4))),
      },
      {
        version: 8,
        firstRunAt: DAY_ONE + 3 * DAY + 3600_000,
        lastRunAt: DAY_ONE + 6 * DAY + 3600_000,
        totals: passFail(80, 62, 1.6),
        series: days.slice(3).map((at) => point(at, passFail(20, 16, 0.4))),
      },
    ],
    scoreHistogram: null,
    ...overrides,
  };
}

const monitor = (overrides: Record<string, unknown> = {}) => ({
  id: "mon_judge",
  name: "Refund within policy",
  checkType: "langevals/llm_boolean",
  level: "trace",
  enabled: true,
  executionMode: "ON_MESSAGE",
  evaluator: null,
  ...overrides,
});

const host = (options: ConstructorParameters<typeof FakeMonitorHost>[0] = {}) =>
  new FakeMonitorHost({
    editorEnabled: true,
    params: { monitorId: "mon_judge" },
    grants: new Set(["evaluations:view", "evaluations:manage", "cost:view"]),
    ...options,
  });

const BOX = { x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 220, width: 640, height: 220 };

beforeAll(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // jsdom has no layout: the chart's container gets a box so Recharts draws.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    ...BOX,
    toJSON: () => BOX,
  }));
});

afterAll(() => vi.restoreAllMocks());

beforeEach(() => {
  state.monitor = monitor();
  state.monitorError = null;
  state.results = versionedResults();
  state.resultsError = null;
  state.experiments = [];
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

describe("given an online evaluation with results", () => {
  describe("when the viewer opens its details page", () => {
    /** @scenario The Results tab opens on the last seven days */
    it("reads the last seven days in the viewer's zone and shows name, engine, level and status", () => {
      const before = Date.now();
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      const input = calls.resultsQuery.mock.calls[0]?.[0] as {
        start: number;
        end: number;
        timeZone: string;
        monitorId: string;
      };
      expect(input.monitorId).toBe("mon_judge");
      expect(input.timeZone).toBe("Europe/Amsterdam");
      expect(input.end - input.start).toBe(7 * DAY);
      expect(input.end).toBeGreaterThan(before);
      expect(screen.getByRole("heading", { name: "Refund within policy" })).toBeInTheDocument();
      const facts = screen.getByTestId("monitor-details-facts");
      expect(within(facts).getByText("LLM judge")).toBeInTheDocument();
      expect(within(facts).getByText("Trace")).toBeInTheDocument();
      expect(within(facts).getByText("Active")).toBeInTheDocument();
    });

    /** @scenario A pass or fail evaluation charts its pass rate and marks where a new version started */
    it("shows pass rate, runs and cost, marks v8 on the chart and gives each version a row", () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(screen.getByTestId("results-headline")).toHaveTextContent("Pass rate85%");
      expect(screen.getByTestId("results-runs")).toHaveTextContent("140");
      expect(screen.getByTestId("results-cost")).toHaveTextContent("$2.80");
      const chart = screen.getByTestId("results-chart");
      expect(chart.querySelector(".recharts-label")?.textContent).toBe("v8");
      expect(chart.querySelector(".recharts-reference-line-line")?.getAttribute("x")).toBe(
        "Fri 11 Dec",
      );
      const v7 = screen.getByTestId("results-version-v7");
      expect(v7).toHaveTextContent("60");
      expect(v7).toHaveTextContent("95% pass, 3 of 60 failed");
      expect(v7).toHaveTextContent("$1.20");
      const v8 = screen.getByTestId("results-version-v8");
      expect(v8).toHaveTextContent("78% pass, 18 of 80 failed");
      expect(v8).toHaveTextContent("$1.60");
    });
  });

  describe("when the viewer picks 30 days", () => {
    /** @scenario Picking another window reads that window */
    it("reads the thirty days up to now", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      await user.click(screen.getByText("30 days"));

      const last = calls.resultsQuery.mock.calls.at(-1)?.[0] as { start: number; end: number };
      expect(last.end - last.start).toBe(30 * DAY);
    });
  });
});

describe("given an evaluation that scored from 0 to 1", () => {
  /** @scenario A scored evaluation shows how its scores spread */
  it("shows each bin's count", () => {
    state.results = versionedResults({
      metric: "score",
      totals: totals({ runs: 30, scoreCount: 30, meanScore: 0.6 }),
      versions: [],
      scoreHistogram: {
        min: 0,
        max: 1,
        bins: Array.from({ length: 10 }, (_, at) => ({
          from: at / 10,
          to: (at + 1) / 10,
          count: at + 1,
        })),
      },
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const bars = within(screen.getByTestId("results-score-spread")).getAllByTestId("daily-bar");
    expect(bars).toHaveLength(10);
    expect(bars[0]).toHaveAttribute("title", "0 to 0.10: 1 scores");
    expect(bars[9]).toHaveAttribute("title", "0.90 to 1: 10 scores");
  });
});

describe("given an evaluation that answered labels", () => {
  /** @scenario A category evaluation shows each label's share in one neutral colour */
  it("lists each label's share, most common first, with no failure colour", () => {
    state.results = versionedResults({
      metric: "label",
      totals: totals({
        runs: 50,
        labels: [
          { label: "billing", count: 30, share: 0.6, grouped: false },
          { label: "shipping", count: 20, share: 0.4, grouped: false },
        ],
      }),
      versions: [],
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const rows = within(screen.getByTestId("results-label-share")).getAllByTestId(
      "results-label-row",
    );
    expect(rows.map((row) => row.textContent)).toEqual(["billing60%30", "shipping40%20"]);
    const fills = screen.getByTestId("results-label-share").querySelectorAll("[data-fill-ratio]");
    expect(fills).toHaveLength(2);
    for (const fill of fills) {
      expect(getComputedStyle(fill).background).toBe("var(--chakra-colors-fg-subtle)");
    }
  });
});

describe("given an evaluation that did not run in the window", () => {
  /** @scenario A window without runs says so */
  it("says there were no runs", () => {
    state.results = versionedResults({ metric: null, totals: totals(), series: [], versions: [] });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByText("No runs in this window")).toBeInTheDocument();
  });
});

describe("given a viewer who may view evaluations but not cost", () => {
  /** @scenario A viewer without cost access sees the Results tab's cost as hidden */
  it("hides the cost in the totals and every version row", () => {
    state.results = versionedResults({
      totals: { ...passFail(140, 119, null) },
      versions: (versionedResults().versions as Record<string, unknown>[]).map((version) => ({
        ...version,
        totals: { ...(version.totals as object), costUsd: null },
      })),
    });
    renderWithMonitorHost(
      <OnlineEvaluationDetailsScreen />,
      host({ grants: new Set(["evaluations:view"]) }),
    );

    expect(screen.getByTestId("results-cost")).toHaveTextContent("Hidden");
    expect(screen.getByTestId("results-version-cost-v7")).toHaveTextContent("Hidden");
    expect(screen.getByTestId("results-version-cost-v8")).toHaveTextContent("Hidden");
  });
});

describe("given a project without the online evaluations editor", () => {
  /** @scenario The details page says the results are off while the editor is off */
  it("says the results are not on and reads nothing", () => {
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host({ editorEnabled: false }));

    expect(screen.getByText("Results are not on for this project")).toBeInTheDocument();
    expect(calls.resultsQuery).not.toHaveBeenCalled();
  });
});

describe("given an evaluation id the project does not have", () => {
  /** @scenario The details page says when the evaluation does not exist */
  it("says it was not found and links back to the list", () => {
    state.monitor = null;
    state.monitorError = new Error("monitor_not_found");
    state.resultsError = new Error("monitor_not_found");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByText("Online evaluation not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Online evaluations" })).toHaveAttribute(
      "href",
      "/web-app/online-evaluations",
    );
  });
});

describe("given an evaluation whose read failed", () => {
  /** @scenario The details page offers a retry when the evaluation cannot be read */
  it("says so instead of loading forever, and reads it again on Try again", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = null;
    state.monitorError = new Error("internal_error");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const banner = screen.getByTestId("monitor-details-error");
    expect(banner).toHaveTextContent("Couldn't load this online evaluation");
    await user.click(within(banner).getByRole("button", { name: "Try again" }));
    expect(calls.monitorRefetch).toHaveBeenCalled();
  });
});

describe("given a results read that failed", () => {
  /** @scenario The Results tab offers a retry when its read failed */
  it("says so and reads the window again on Try again", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.resultsError = new Error("internal_error");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const banner = screen.getByTestId("results-error");
    await user.click(within(banner).getByRole("button", { name: "Try again" }));
    expect(calls.resultsRefetch).toHaveBeenCalled();
  });
});

describe("given a version whose first day only errored", () => {
  /** @scenario A version whose first day only errored is marked at its first result */
  it("marks the version at the first day it has a result", () => {
    const base = versionedResults();
    const errorsOnly = totals({ runs: 0, errors: 5 });
    state.results = {
      ...base,
      series: [...base.series.slice(0, 3), point(3, errorsOnly), ...base.series.slice(4)],
      versions: [
        base.versions[0],
        {
          ...base.versions[1],
          series: [point(3, errorsOnly), ...base.versions[1]!.series.slice(1)],
        },
      ],
    };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const chart = screen.getByTestId("results-chart");
    expect(chart.querySelector(".recharts-label")?.textContent).toBe("v8");
    expect(chart.querySelector(".recharts-reference-line-line")?.getAttribute("x")).toBe(
      "Sat 12 Dec",
    );
  });
});

describe("given the viewer pauses the evaluation on its details page", () => {
  /** @scenario A status change on the details page shows on the list */
  it("refreshes the list, the summaries and the details read", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    await user.click(screen.getByRole("checkbox", { name: "Pause Refund within policy" }));

    expect(calls.toggle).toHaveBeenCalledWith({
      id: "mon_judge",
      projectId: "proj-1",
      enabled: false,
    });
    const refreshed = calls.invalidated.mock.calls.map(([name]) => name);
    expect(refreshed).toEqual(
      expect.arrayContaining(["getAllForProject", "getById", "listOnlineEvaluationSummaries"]),
    );
  });
});

describe("given a legacy evaluation published from an experiment", () => {
  /** @scenario A legacy experiment-backed evaluation is edited in its workbench */
  it("opens the experiment's workbench on Edit", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = monitor({ experimentId: "exp_1" });
    state.experiments = [
      { id: "exp_1", slug: "refund-check", workbenchState: { task: "real_time" } },
    ];
    const fake = host({
      grants: new Set(["evaluations:view", "evaluations:manage", "experiments:view"]),
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    await user.click(screen.getByTestId("monitor-details-edit"));

    expect(fake.navigations).toEqual(["/web-app/experiments/workbench/refund-check"]);
  });
});

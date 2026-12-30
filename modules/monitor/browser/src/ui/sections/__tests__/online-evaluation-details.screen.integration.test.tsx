/**
 * @vitest-environment jsdom
 *
 * Tests an online evaluation's details page: the Results tab over the window the viewer picks,
 * its chart, label share, score spread and versions, and the pages it shows when it cannot.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */

import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MonitorHostProvider } from "../../../model/monitor-host.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const DAY = 24 * 60 * 60 * 1000;
const DAY_ONE = Date.UTC(2026, 11, 7, 23, 0);

const { state, calls } = vi.hoisted(() => ({
  state: {
    monitor: null as Record<string, unknown> | null,
    terms: { kind: "charged", pausedUntil: null } as {
      kind: string;
      monthlyMaximumNanoUsd?: number;
      usedNanoUsd?: number;
      pausedUntil: number | null;
    },
    monitorError: null as unknown,
    weekLastRunAt: null as number | null,
    results: null as Record<string, unknown> | null,
    /** What the last year answers; null answers it as any other window. */
    yearResults: null as Record<string, unknown> | null,
    resultsError: null as unknown,
    experiments: [] as { id: string; slug: string; workbenchState: unknown }[],
    experimentsPending: false,
    experimentsError: null as unknown,
    toggleError: null as unknown,
    /** Why the PII model cannot run here; null when it can. */
    piiUnavailable: null as Record<string, unknown> | null,
    piiRead: "ready" as "ready" | "loading" | "error",
    latest: null as { results: Record<string, unknown>[] } | null,
    latestError: null as unknown,
    /** The organization's plan as `plan.getActivePlan` answers it; null while unread. */
    planFree: null as boolean | null,
    planFailed: false,
  },
  calls: {
    latestRefetch: vi.fn(),
    piiRefetch: vi.fn(),
    resultsQuery: vi.fn(),
    toggle: vi.fn(),
    accept: vi.fn(),
    written: vi.fn(),
    monitorRefetch: vi.fn(),
    resultsRefetch: vi.fn(),
    experimentsRefetch: vi.fn(),
  },
}));

type Query = { useQuery: (input: unknown, options: { enabled: boolean }) => unknown };
type Written = {
  setData: (input: unknown, update: (held: unknown) => unknown) => void;
  invalidate: () => void;
};
/** The slice of the monitor client the details page calls, and nothing more. */
type DetailsClient = {
  useUtils: () => {
    monitors: {
      getAllForProject: Written;
      getById: Written;
      getPiiCheckTerms: { invalidate: () => void; setData: () => void };
    };
    evaluations: {
      getOnlineEvaluationBackfill: { invalidate: () => void };
      availableEvaluators: { invalidate: () => void };
    };
  };
  monitors: {
    getById: { useQuery: () => unknown };
    getPiiCheckTerms: Query;
    acceptPiiChecksPrice: { useMutation: () => unknown };
    toggle: {
      useMutation: (options: {
        onSuccess: (result: unknown, input: unknown) => void;
        onError: (error: unknown) => void;
      }) => unknown;
    };
  };
  experiments: { getAllByProjectId: Query };
  plan: { getActivePlan: Query };
  currency: { billedCurrency: Query; detectCurrency: Query };
  evaluations: {
    getOnlineEvaluationResults: Query;
    listOnlineEvaluationSummaries: Query;
    listOnlineEvaluationTopics: Query;
    listOnlineEvaluationLatestResults: Query;
    availableEvaluators: Query;
  };
};

/** Records what a cache write leaves behind, applied to a list or a monitor that was active. */
const writtenTo = ({ name, held }: { name: string; held: unknown }): Written => ({
  invalidate: () => {},
  setData: (input, update) => calls.written(name, input, update(held)),
});

vi.mock("../../../behavior/use-online-evaluation-backfill.ts", () => ({
  useOnlineEvaluationBackfill: () => ({ state: { data: undefined }, start: {}, stop: {} }),
}));

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: createApiFixture<DetailsClient>(
    {
      useUtils: () => ({
        monitors: {
          getAllForProject: writtenTo({
            name: "getAllForProject",
            held: [
              { id: "mon_judge", enabled: true },
              { id: "mon_other", enabled: true },
            ],
          }),
          getById: writtenTo({ name: "getById", held: { id: "mon_judge", enabled: true } }),
          getPiiCheckTerms: { invalidate: () => {}, setData: () => {} },
        },
        evaluations: {
          getOnlineEvaluationBackfill: { invalidate: () => {} },
          availableEvaluators: { invalidate: () => {} },
        },
      }),
      monitors: createApiFixture<DetailsClient["monitors"]>(
        {
          getById: {
            useQuery: () => ({
              data: state.monitor ?? undefined,
              error: state.monitorError,
              isError: !!state.monitorError,
              refetch: calls.monitorRefetch,
            }),
          },
          getPiiCheckTerms: {
            useQuery: (_input, options) => ({
              data: options.enabled ? state.terms : undefined,
              isError: false,
            }),
          },
          acceptPiiChecksPrice: {
            useMutation: () => ({ isPending: false, mutateAsync: async () => calls.accept() }),
          },
          toggle: {
            useMutation: (options) => ({
              mutate: (input: unknown) => {
                calls.toggle(input);
                if (state.toggleError) options.onError(state.toggleError);
                else options.onSuccess(undefined, input);
              },
            }),
          },
        },
        "monitorApi.monitors",
      ),
      plan: createApiFixture<DetailsClient["plan"]>(
        {
          getActivePlan: {
            useQuery: (_input, options) => ({
              data:
                options.enabled && state.planFree !== null
                  ? {
                      free: state.planFree,
                      type: state.planFree ? "FREE" : "GROWTH_SEAT_USD_MONTHLY",
                    }
                  : undefined,
              isError: options.enabled && state.planFailed,
            }),
          },
        },
        "monitorApi.plan",
      ),
      currency: createApiFixture<DetailsClient["currency"]>(
        {
          billedCurrency: { useQuery: () => ({ data: undefined, isError: false }) },
          detectCurrency: {
            useQuery: () => ({ data: { currency: "USD" }, isError: false, refetch: () => {} }),
          },
        },
        "monitorApi.currency",
      ),
      experiments: createApiFixture<DetailsClient["experiments"]>(
        {
          getAllByProjectId: {
            useQuery: (_input, options) => ({
              data:
                options.enabled && !state.experimentsPending && !state.experimentsError
                  ? state.experiments
                  : undefined,
              isError: options.enabled && !!state.experimentsError,
              error: state.experimentsError,
              refetch: calls.experimentsRefetch,
            }),
          },
        },
        "monitorApi.experiments",
      ),
      evaluations: createApiFixture<DetailsClient["evaluations"]>(
        {
          listOnlineEvaluationSummaries: {
            useQuery: () => ({
              data: {
                evaluations: [{ monitorId: "mon_judge", lastRunAt: state.weekLastRunAt }],
              },
            }),
          },
          listOnlineEvaluationTopics: {
            useQuery: () => ({ data: undefined, isError: false, error: null, isLoading: false }),
          },
          availableEvaluators: {
            useQuery: () => ({
              data:
                state.piiRead === "ready"
                  ? { "presidio/pii_detection": { unavailable: state.piiUnavailable ?? undefined } }
                  : undefined,
              isError: state.piiRead === "error",
              refetch: calls.piiRefetch,
            }),
          },
          listOnlineEvaluationLatestResults: {
            useQuery: (_input, options) => ({
              data: options.enabled && !state.latestError ? (state.latest ?? undefined) : undefined,
              error: state.latestError,
              isError: !!state.latestError,
              refetch: calls.latestRefetch,
            }),
          },
          getOnlineEvaluationResults: {
            useQuery: (input, options) => {
              if (options.enabled) calls.resultsQuery(input);
              const { start, end } = input as { start: number; end: number };
              const isYear = end - start === 365 * 24 * 60 * 60 * 1000;
              const results = (isYear ? state.yearResults : null) ?? state.results;
              return {
                data: options.enabled && !state.resultsError ? results : undefined,
                error: options.enabled ? state.resultsError : null,
                isError: options.enabled && !!state.resultsError,
                isLoading: false,
                refetch: calls.resultsRefetch,
              };
            },
          },
        },
        "monitorApi.evaluations",
      ),
    },
    "monitorApi",
  ),
}));

const totals = (overrides: Record<string, unknown> = {}) => ({
  runs: 0,
  errors: 0,
  skipped: 0,
  passed: 0,
  passCount: 0,
  matched: 0,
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
  state.weekLastRunAt = Date.now();
  state.yearResults = null;
  state.results = versionedResults();
  state.resultsError = null;
  state.experiments = [];
  state.experimentsPending = false;
  state.planFree = null;
  state.planFailed = false;
  state.experimentsError = null;
  state.toggleError = null;
  state.latest = { results: [] };
  state.latestError = null;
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
      expect(within(facts).getByTestId("engine-chip").querySelector("svg")).not.toBeNull();
      expect(
        within(screen.getByTestId("monitor-details-status")).getByText("Active"),
      ).toBeInTheDocument();
    });

    /** @scenario "A long name on the details page is cut beside the engine and level" */
    it("keeps the link back, the name, the engine and the level on one line that shrinks", () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      const heading = screen.getByRole("heading", { level: 1, name: "Refund within policy" });
      expect(getComputedStyle(heading).textOverflow).toBe("ellipsis");
      expect(getComputedStyle(heading).overflow).toBe("hidden");
      const line = heading.parentElement as HTMLElement;
      expect(getComputedStyle(line).minWidth).toMatch(/^0/);
      expect(line).toContainElement(screen.getByRole("link", { name: /Online evaluations/ }));
      expect(line).toContainElement(screen.getByTestId("monitor-details-facts"));
      expect(line).not.toContainElement(screen.getByTestId("monitor-details-status"));
    });

    /** @scenario The details page has one header row with the name, engine, level, status and Edit */
    it("puts everything about the evaluation in one header row, its name once", () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      const heading = screen.getByRole("heading", { level: 1, name: "Refund within policy" });
      const header = heading.closest<HTMLElement>("[data-page-header]");
      expect(header).not.toBeNull();
      expect(screen.getAllByText("Refund within policy")).toHaveLength(1);
      expect(header).toContainElement(screen.getByRole("link", { name: /Online evaluations/ }));

      const facts = within(header as HTMLElement).getByTestId("monitor-details-facts");
      expect(heading.nextElementSibling).toBe(facts);
      expect(within(facts).getByTestId("engine-chip")).toHaveTextContent("LLM judge");
      expect(within(facts).getByTestId("level-chip")).toHaveTextContent("Trace");

      const status = within(header as HTMLElement).getByTestId("monitor-details-status");
      expect(status).toHaveTextContent("Active");
      expect(
        within(status).getByRole("checkbox", { name: "Pause Refund within policy" }),
      ).toBeChecked();
      expect(status.nextElementSibling).toBe(screen.getByTestId("monitor-details-edit"));
      expect(screen.queryByRole("navigation", { name: "Online evaluation pages" })).toBeNull();
    });

    describe("when its traces stopped coming", () => {
      const openOn = (day: string, options: Parameters<typeof host>[0] = {}) => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(day) });
        return renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host(options));
      };
      afterEach(() => vi.useRealTimers());

      /** @scenario An evaluation whose traces stopped coming says since when */
      it("says since when it judged nothing, and nothing while it still runs", () => {
        state.weekLastRunAt = Date.parse("2026-12-14T10:00:00Z");
        const { unmount } = openOn("2026-12-14T12:00:00Z");
        expect(screen.queryByTestId("results-quiet")).toBeNull();
        unmount();

        openOn("2026-12-18T10:00:00Z");
        expect(screen.getByTestId("results-quiet")).toHaveTextContent("No results since 14 Dec");
      });

      /** @scenario An evaluation whose traces stopped coming says since when */
      it("says the same in every window when it last ran before this week", async () => {
        state.weekLastRunAt = null;
        state.yearResults = versionedResults();
        state.results = { ...versionedResults(), totals: totals({ skipped: 4 }), versions: [] };
        openOn("2026-12-30T10:00:00Z");
        expect(screen.getByTestId("results-empty")).toBeInTheDocument();
        for (const window of ["24 hours", "30 days", "7 days"]) {
          await userEvent.click(screen.getByText(window));
          expect(screen.getByTestId("results-quiet")).toHaveTextContent("No results since 14 Dec");
        }
      });

      /** @scenario An evaluation whose traces stopped coming says since when */
      it("goes by its last run over an older window from a link, not by the window's", () => {
        state.weekLastRunAt = Date.parse("2026-12-26T10:00:00Z");
        const query = { startDate: "2026-12-07T23:00:00Z", endDate: "2026-12-14T23:00:00Z" };
        openOn("2026-12-30T10:00:00Z", { query });
        expect(screen.getByTestId("results-quiet")).toHaveTextContent("No results since 26 Dec");
      });

      /** @scenario An evaluation whose traces stopped coming says since when */
      it("names no day when it never ran in the last year", () => {
        state.weekLastRunAt = null;
        state.yearResults = { ...versionedResults(), versions: [] };
        openOn("2026-12-30T10:00:00Z");
        expect(screen.queryByTestId("results-quiet")).toBeNull();
      });
    });

    /** @scenario A pass or fail evaluation charts its pass rate and marks where a new version started */
    it("shows pass rate, runs and cost, marks v8 on the chart and gives each version its result and cost", () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(screen.getByText("By evaluator version")).toBeInTheDocument();
      const versions = screen.getByTestId("results-version-v7").closest("table")!;
      const headers = within(versions).getAllByRole("columnheader");
      expect(headers.map(({ textContent }) => textContent)).toEqual([
        "Evaluator version",
        "Ran",
        "Result",
        "Cost",
      ]);
      expect(screen.getByTestId("results-headline")).toHaveTextContent("Pass rate85%");
      expect(screen.getByTestId("results-runs")).toHaveTextContent("140");
      expect(screen.getByTestId("results-cost")).toHaveTextContent("$2.80");
      const marker = within(screen.getByTestId("results-chart")).getByTestId("daily-bar-marker");
      expect(marker).toHaveTextContent("v8");
      expect(within(marker.parentElement!).getByTestId("daily-bar")).toHaveAttribute(
        "aria-label",
        expect.stringMatching(/^Fri 11 Dec: /),
      );
      const v7 = screen.getByTestId("results-version-v7");
      expect(within(v7).getAllByRole("cell")).toHaveLength(4);
      expect(v7).toHaveTextContent("95% pass, 3 of 60 failed");
      expect(v7).toHaveTextContent("$1.20");
      const v8 = screen.getByTestId("results-version-v8");
      expect(v8).toHaveTextContent("78% pass, 18 of 80 failed");
      expect(v8).toHaveTextContent("$1.60");
    });
  });

  describe("when a link names the window, as an alert's does", () => {
    /** @scenario A link that names a window, as an alert's does, opens the results over it */
    it("reads the linked hour, then seven days for a link without both dates", () => {
      const startDate = "2026-12-11T10:00:00.000Z";
      const endDate = "2026-12-11T11:00:00.000Z";
      const linked = renderWithMonitorHost(
        <OnlineEvaluationDetailsScreen />,
        host({ query: { startDate, endDate } }),
      );

      const first = calls.resultsQuery.mock.calls.at(-1)?.[0] as { start: number; end: number };
      expect(first).toMatchObject({ start: Date.parse(startDate), end: Date.parse(endDate) });
      expect(screen.getByTestId("results-linked-window")).toHaveTextContent(
        "The window from the link",
      );
      linked.unmount();

      const unlinked = renderWithMonitorHost(
        <OnlineEvaluationDetailsScreen />,
        host({ query: { startDate } }),
      );
      const last = calls.resultsQuery.mock.calls.at(-1)?.[0] as { start: number; end: number };
      expect(last.end - last.start).toBe(7 * DAY);
      expect(screen.queryByTestId("results-linked-window")).not.toBeInTheDocument();
      unlinked.unmount();

      renderWithMonitorHost(
        <OnlineEvaluationDetailsScreen />,
        host({ query: { startDate: "2025-01-01T00:00:00Z", endDate: "2026-03-01T00:00:00Z" } }),
      );
      const tooLong = calls.resultsQuery.mock.calls.at(-1)?.[0] as { start: number; end: number };
      expect(tooLong.end - tooLong.start).toBe(7 * DAY);
    });

    /** @scenario A link that names a window, as an alert's does, opens the results over it */
    it("reads the new window when the link moves to another one", () => {
      const first = { startDate: "2026-12-11T10:00:00.000Z", endDate: "2026-12-11T11:00:00.000Z" };
      const next = { startDate: "2026-12-12T10:00:00.000Z", endDate: "2026-12-12T11:00:00.000Z" };
      const view = renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host({ query: first }));
      expect(calls.resultsQuery.mock.calls.at(-1)?.[0]).toMatchObject({
        start: Date.parse(first.startDate),
      });
      view.rerender(
        <MonitorHostProvider value={host({ query: next })}>
          <OnlineEvaluationDetailsScreen />
        </MonitorHostProvider>,
      );
      expect(calls.resultsQuery.mock.calls.at(-1)?.[0]).toMatchObject({
        start: Date.parse(next.startDate),
        end: Date.parse(next.endDate),
      });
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
    expect(bars[0]).toHaveAttribute("aria-label", "0 to 0.10: 1 scores");
    expect(bars[9]).toHaveAttribute("aria-label", "0.90 to 1: 10 scores");
  });
});

describe("given a pass or fail evaluation whose scores were read back", () => {
  /** @scenario A pass or fail evaluation shows no score spread */
  it("shows no score spread", () => {
    state.results = versionedResults({
      metric: "pass_rate",
      totals: totals({ runs: 5, passCount: 5, passed: 3, passRate: 0.6 }),
      versions: [],
      scoreHistogram: {
        min: 0,
        max: 1,
        bins: Array.from({ length: 10 }, (_, at) => ({
          from: at / 10,
          to: (at + 1) / 10,
          count: [2, 0, 0, 0, 0, 0, 0, 0, 0, 3][at] ?? 0,
        })),
      },
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("results-chart")).toBeInTheDocument();
    expect(screen.queryByTestId("results-score-spread")).toBeNull();
  });

  /** @scenario A window that mixes a score version and a pass or fail version shows the spread */
  it("shows the spread when an earlier version scored", () => {
    const scored = totals({ runs: 10, scoreCount: 10, meanScore: 0.4 });
    const passed = totals({ runs: 5, passCount: 5, passed: 3, passRate: 0.6, scoreCount: 5 });
    state.results = versionedResults({
      metric: "pass_rate",
      totals: totals({ runs: 15, passCount: 5, passed: 3, passRate: 0.6, scoreCount: 15 }),
      versions: [
        { version: 1, firstRunAt: DAY_ONE, lastRunAt: DAY_ONE + DAY, totals: scored, series: [] },
        {
          version: 2,
          firstRunAt: DAY_ONE + 2 * DAY,
          lastRunAt: DAY_ONE + 3 * DAY,
          totals: passed,
          series: [],
        },
      ],
      scoreHistogram: {
        min: 0,
        max: 1,
        bins: Array.from({ length: 10 }, (_, at) => ({
          from: at / 10,
          to: (at + 1) / 10,
          count: 1,
        })),
      },
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("results-score-spread")).toBeInTheDocument();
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
  /** @scenario A deterministic evaluation leads with its matches */
  it("leads a deterministic evaluation with its matches at no cost", () => {
    state.monitor = monitor({
      checkType: "langwatch/query",
      evaluator: {
        type: "evaluator",
        config: { evaluatorType: "langwatch/query", settings: { column: "matched" } },
        engine: { kind: "query", resultType: "matched", column: "matched", failOnMatch: true },
      },
    });
    const labels = [
      { label: "No match", count: 833, share: 0.98, grouped: false },
      { label: "Matched", count: 17, share: 0.02, grouped: false },
    ];
    state.results = versionedResults({
      totals: { ...passFail(850, 833, 0), matched: 17, labels },
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const headline = screen.getByTestId("results-headline");
    expect(headline).toHaveTextContent("Matched");
    expect(headline).toHaveTextContent("17");
    expect(headline).toHaveTextContent("of 850 traces, 2%");
    expect(screen.getByTestId("results-pass-rate")).toHaveTextContent(
      "Pass rate98%17 of 850 failed",
    );
    expect(screen.getByTestId("results-cost")).toHaveTextContent("$0.00");
  });

  /** @scenario A window without runs says so */
  it("says there were no runs", () => {
    state.results = versionedResults({ metric: null, totals: totals(), series: [], versions: [] });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByText("Nothing judged in this window")).toBeInTheDocument();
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
    // The window still has a pass rate on Friday, from v7's runs that day.
    state.results = {
      ...base,
      versions: [
        base.versions[0],
        {
          ...base.versions[1],
          series: [point(3, errorsOnly), ...base.versions[1]!.series.slice(1)],
        },
      ],
    };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const marker = within(screen.getByTestId("results-chart")).getByTestId("daily-bar-marker");
    expect(marker).toHaveTextContent("v8");
    expect(within(marker.parentElement!).getByTestId("daily-bar")).toHaveAttribute(
      "aria-label",
      expect.stringMatching(/^Sat 12 Dec: /),
    );
  });
});

describe("given the viewer pauses the evaluation on its details page", () => {
  /** @scenario A status change on the details page shows on the list */
  it("writes the confirmed status into the list and the details read", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    await user.click(screen.getByRole("checkbox", { name: "Pause Refund within policy" }));

    expect(calls.toggle).toHaveBeenCalledWith({
      id: "mon_judge",
      projectId: "proj-1",
      enabled: false,
    });
    expect(calls.written).toHaveBeenCalledWith("getAllForProject", { projectId: "proj-1" }, [
      { id: "mon_judge", enabled: false },
      { id: "mon_other", enabled: true },
    ]);
    expect(calls.written).toHaveBeenCalledWith(
      "getById",
      { projectId: "proj-1", id: "mon_judge" },
      { id: "mon_judge", enabled: false },
    );
  });
});

describe("given PII detection that is switched off", () => {
  const OLDER = { createdAt: "2027-01-11T23:59:59.000Z" };
  const NEWER = { createdAt: "2027-01-12T00:00:00.000Z" };
  const RUNS_SIMPLE_CHECK =
    "This runs the free simple check. Our PII model also finds names and places it misses.";

  beforeEach(() => {
    state.monitor = monitor({
      enabled: false,
      checkType: "presidio/pii_detection",
      evaluator: null,
    });
    state.piiUnavailable = null;
    state.piiRead = "ready";
    state.terms = { kind: "charged", pausedUntil: null };
    calls.accept.mockReset();
  });

  const switchOn = async (user: ReturnType<typeof userEvent.setup>) => {
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    await user.click(screen.getByRole("checkbox", { name: "Resume Refund within policy" }));
    return screen.findByTestId("pii-price-dialog");
  };

  /** @scenario "Switching PII detection on shows its price first" */
  it("shows the price, and switches it on only once confirmed", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const dialog = await switchOn(user);

    expect(dialog).toHaveTextContent("$0.50 per 1M characters");
    expect(calls.toggle).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Switch on" }));
    expect(calls.toggle).toHaveBeenCalledWith({
      id: "mon_judge",
      projectId: "proj-1",
      enabled: true,
    });
  });

  /** @scenario "A PII guardrail that is off says what that means" */
  it("says a guardrail that is off lets everything through, on the page and not in the dialog", async () => {
    const line = "Off. This guardrail checks nothing and lets everything through.";
    state.monitor = { ...state.monitor, executionMode: "AS_GUARDRAIL" };
    const dialog = await switchOn(userEvent.setup({ pointerEventsCheck: 0 }));

    expect(screen.getByTestId("pii-guardrail-off")).toHaveTextContent(line);
    expect(dialog).not.toHaveTextContent("This guardrail checks nothing");
  });

  /** @scenario "A PII guardrail that is off says what that means" */
  it("does not say it of an evaluation that is off", async () => {
    const dialog = await switchOn(userEvent.setup({ pointerEventsCheck: 0 }));

    expect(screen.queryByTestId("pii-guardrail-off")).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("This guardrail checks nothing");
  });

  /** @scenario "PII detection that is on with no accepted price offers the price again" */
  it("offers the price of one that is on, and an admin's yes accepts it", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = { ...state.monitor, enabled: true };
    state.terms = {
      kind: "not_accepted",
      monthlyMaximumNanoUsd: 100_000_000_000,
      pausedUntil: null,
    };
    const grants = new Set(["evaluations:view", "evaluations:manage", "organization:manage"]);
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host({ grants }));

    await user.click(screen.getByTestId("pii-confirm-price"));
    const dialog = await screen.findByTestId("pii-price-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Confirm price" }));

    await waitFor(() => expect(calls.accept).toHaveBeenCalledOnce());
    expect(calls.toggle).not.toHaveBeenCalled();
  });

  /** @scenario "PII detection that is on with no accepted price offers the price again" */
  it.each([
    { mode: "ON_MESSAGE", made: OLDER, isAdmin: true, says: RUNS_SIMPLE_CHECK },
    { mode: "AS_GUARDRAIL", made: OLDER, isAdmin: false, says: RUNS_SIMPLE_CHECK },
    {
      mode: "ON_MESSAGE",
      made: NEWER,
      isAdmin: true,
      says: "Traces are not checked until our PII model is switched on.",
    },
    {
      mode: "AS_GUARDRAIL",
      made: NEWER,
      isAdmin: false,
      says: "This guardrail checks nothing and lets everything through until our PII model is switched on.",
    },
  ])("says what a $mode check does and the price: $says", ({ mode, made, isAdmin, says }) => {
    state.monitor = { ...state.monitor, enabled: true, executionMode: mode, ...made };
    state.terms = { kind: "not_accepted", pausedUntil: null };
    state.piiUnavailable = {
      reason: "The price is not accepted.",
      howToEnable: "Accept it.",
      link: { label: "Data privacy", href: "/settings/data-privacy" },
    };
    const grants = new Set(["evaluations:view", ...(isAdmin ? ["organization:manage"] : [])]);
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host({ grants }));

    const next = isAdmin ? "Use the PII model" : " Ask an organization admin to switch it on.";
    expect(screen.getByTestId("pii-price-unconfirmed").textContent).toBe(
      `${says} PII detection costs $0.50 per 1M characters it reads.${next}`,
    );
    expect(screen.queryAllByRole("button", { name: "Use the PII model" })).toHaveLength(
      isAdmin ? 1 : 0,
    );
  });

  /** @scenario "PII detection that is on and checks nothing says so in its status" */
  it.each([
    {
      what: "a new one with no price accepted",
      made: NEWER,
      kind: "not_accepted",
      says: "Not checking",
    },
    {
      what: "an older one, on the simple check",
      made: OLDER,
      kind: "not_accepted",
      says: "Active",
    },
    { what: "one past the maximum", made: OLDER, kind: "charged", says: "Not checking" },
  ])("says $says of $what, with the switch still there", async ({ made, kind, says }) => {
    const isPriced = kind === "charged";
    state.monitor = { ...state.monitor, enabled: true, ...made };
    state.terms = { kind, pausedUntil: isPriced ? Date.UTC(2027, 1, 1) : null };
    if (!isPriced) {
      state.piiUnavailable = {
        reason: "The price is not accepted.",
        howToEnable: "Accept it.",
        link: { label: "Data privacy", href: "/settings/data-privacy" },
      };
    }
    const grants = new Set(["evaluations:view", "evaluations:manage"]);
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host({ grants }));

    const status = within(screen.getByTestId("monitor-details-status"));
    expect(status.getByText(says)).toBeInTheDocument();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(status.getByRole("checkbox"));
    expect(calls.toggle).toHaveBeenCalledWith({
      id: "mon_judge",
      projectId: "proj-1",
      enabled: false,
    });
  });

  /** @scenario "PII detection that is on with no accepted price offers the price again" */
  it("says nothing of a wait where the model runs before the price is accepted", () => {
    state.monitor = { ...state.monitor, enabled: true, ...OLDER };
    state.terms = { kind: "not_accepted", pausedUntil: null };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.queryByTestId("pii-price-unconfirmed")).not.toBeInTheDocument();
  });

  /** @scenario "PII checks paused at the monthly maximum say until when" */
  it.each([
    { mode: "ON_MESSAGE", says: "Until then, traces aren't checked." },
    {
      mode: "AS_GUARDRAIL",
      says: "Until then, this guardrail checks nothing and lets everything through.",
    },
  ])("says when a $mode check starts again and what happens until then", ({ mode, says }) => {
    state.monitor = { ...state.monitor, enabled: true, executionMode: mode };
    state.terms = {
      kind: "charged",
      monthlyMaximumNanoUsd: 100_000_000_000,
      usedNanoUsd: 100_400_000_000,
      pausedUntil: Date.UTC(2027, 0, 1, 12),
    };
    state.planFree = false;
    renderWithMonitorHost(
      <OnlineEvaluationDetailsScreen />,
      host({
        scope: { organizationId: "org-1" },
        grants: new Set(["evaluations:view", "cost:view", "organization:view"]),
      }),
    );

    expect(screen.getByTestId("pii-maximum-reached")).toHaveTextContent(
      `Your organization used $100.40 of its $100 monthly maximum for PII checks. They start again on 1 January. ${says}`,
    );
  });

  /** @scenario "PII detection that is on says why it cannot run" */
  it.each([
    { mode: "ON_MESSAGE", says: "Until then, traces aren't checked." },
    {
      mode: "AS_GUARDRAIL",
      says: "Until then, this guardrail checks nothing and lets everything through.",
    },
  ])("says what is missing, and what a $mode check does until then", (given) => {
    state.monitor = { ...state.monitor, enabled: true, executionMode: given.mode, ...NEWER };
    state.piiUnavailable = { reason: "The model is not set up.", howToEnable: "Set its address." };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("pii-cannot-run")).toHaveTextContent(
      `The model is not set up. Set its address. ${given.says}`,
    );
  });

  /** @scenario "PII detection that is on says why it cannot run" */
  it.each([
    { mode: "ON_MESSAGE", kind: "charged", says: RUNS_SIMPLE_CHECK },
    { mode: "AS_GUARDRAIL", kind: "charged", says: RUNS_SIMPLE_CHECK },
    {
      mode: "ON_MESSAGE",
      kind: "licensed",
      says: "It needs a plan. Upgrade. Until then, traces aren't checked.",
    },
  ])(
    "says what an older $mode check does without the model, under $kind",
    ({ mode, kind, says }) => {
      state.monitor = { ...state.monitor, enabled: true, executionMode: mode, ...OLDER };
      state.terms = { kind, pausedUntil: null };
      state.piiUnavailable = { reason: "It needs a plan.", howToEnable: "Upgrade." };
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(screen.getByTestId("pii-cannot-run").textContent).toBe(says);
    },
  );

  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  it("switches an older one on with the simple check", async () => {
    state.monitor = { ...state.monitor, ...OLDER };
    state.piiUnavailable = {
      reason: "PII detection needs a paid plan.",
      howToEnable: "Upgrade your plan to use it.",
      upgrade: true,
    };
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const dialog = await switchOn(user);

    await user.click(within(dialog).getByRole("button", { name: "Use the simple check" }));

    expect(calls.toggle).toHaveBeenCalledWith({
      id: "mon_judge",
      projectId: "proj-1",
      enabled: true,
    });
  });

  /** @scenario "PII detection that is on says why it cannot run" */
  it.each([
    { made: NEWER, says: "PII detection needs a paid plan. Until then, traces aren't checked." },
    { made: OLDER, says: RUNS_SIMPLE_CHECK },
  ])("leads to the plan page beside: $says", async ({ made, says }) => {
    state.monitor = { ...state.monitor, enabled: true, executionMode: "ON_MESSAGE", ...made };
    state.terms = { kind: "not_accepted", pausedUntil: null };
    state.piiUnavailable = {
      reason: "PII detection needs a paid plan.",
      howToEnable: "Upgrade your plan to use it.",
      upgrade: true,
    };
    const grants = new Set(["evaluations:view", "subscription:manage"]);
    const reader = host({ grants });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, reader);

    expect(screen.getByTestId("pii-cannot-run")).toHaveTextContent(says);
    expect(screen.queryByTestId("pii-confirm-price")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Upgrade plan" }));
    expect(reader.navigations).toEqual(["/settings/subscription"]);
  });

  /** @scenario "PII detection that is on says why it cannot run" */
  it.each([
    { isSelfHosted: false, asks: "Ask an organization admin about upgrading your plan." },
    { isSelfHosted: true, asks: "Ask an organization admin to activate a license." },
  ])("tells a member who may not change it: $asks", ({ isSelfHosted, asks }) => {
    state.monitor = { ...state.monitor, enabled: true, executionMode: "ON_MESSAGE", ...NEWER };
    state.piiUnavailable = { reason: "It is missing.", howToEnable: "Add it.", upgrade: true };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host({ isSelfHosted }));

    expect(screen.getByTestId("pii-cannot-run").textContent).toBe(
      `It is missing. Until then, traces aren't checked. ${asks}`,
    );
  });

  /** @scenario "PII detection that is on says why it cannot run" */
  it("does not say it of one that is off", () => {
    state.piiUnavailable = { reason: "The model is not set up.", howToEnable: "Set its address." };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.queryByTestId("pii-cannot-run")).not.toBeInTheDocument();
  });

  /** @scenario "The dialog waits until the server says whether PII detection can run" */
  it("keeps the button busy while the plan is read, so a click switches nothing on", async () => {
    state.piiRead = "loading";
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const dialog = await switchOn(user);

    await user.click(within(dialog).getByTestId("pii-switch-on"));

    expect(calls.toggle).not.toHaveBeenCalled();
  });

  /** @scenario "The dialog waits until the server says whether PII detection can run" */
  it("says the read failed and offers to try again, with no button to switch it on", async () => {
    state.piiRead = "error";
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const dialog = await switchOn(user);

    expect(dialog).toHaveTextContent("Couldn't check PII detection");
    expect(within(dialog).queryByTestId("pii-switch-on")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(calls.piiRefetch).toHaveBeenCalledTimes(1);
  });

  /** @scenario "The dialog says why PII detection cannot be switched on" */
  it("says it needs a paid plan, with no button to switch it on", async () => {
    state.piiUnavailable = {
      reason: "PII detection needs a paid plan.",
      howToEnable: "Upgrade your plan to use it.",
      upgrade: true,
    };
    const dialog = await switchOn(userEvent.setup({ pointerEventsCheck: 0 }));

    expect(dialog).toHaveTextContent("PII detection needs a paid plan.");
    expect(dialog).toHaveTextContent("Ask an organization admin about upgrading your plan.");
    expect(within(dialog).queryByRole("button", { name: "Switch on" })).not.toBeInTheDocument();
  });
});

describe("given the viewer pauses the evaluation on its details page and the change fails", () => {
  /** @scenario A failed status change says so and keeps the switch as it was */
  it("reports the failure and leaves the evaluation running", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.toggleError = new Error("internal_error");
    const fake = host();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    const toggle = screen.getByRole("checkbox", { name: "Pause Refund within policy" });
    await user.click(toggle);

    expect(fake.failures).toEqual([
      { error: state.toggleError, fallbackTitle: "Couldn't change the status" },
    ]);
    expect(calls.written).not.toHaveBeenCalled();
    expect(toggle.closest("label")).toHaveAttribute("data-state", "checked");
  });
});

describe("given an evaluation not published from an experiment", () => {
  const editable = {
    query: "SELECT TraceId FROM traces",
    evaluatorId: "evaluator_1",
    evaluator: { id: "evaluator_1", type: "code", config: { code: "x = 1" } },
    preconditions: [],
  };

  /** @scenario Edit on the details page opens the evaluation in the editor */
  it("opens the evaluation's editor page from Edit, not the drawer", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = monitor(editable);
    const fake = host({ grants: new Set(["evaluations:view", "evaluations:manage"]) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    await user.click(screen.getByTestId("monitor-details-edit"));

    expect(fake.navigations).toEqual(["/web-app/online-evaluations/mon_judge/edit"]);
    expect(fake.overlays).toEqual([]);
  });

  /** @scenario A viewer who may not manage evaluations sees no Edit */
  it("offers no Edit and no status change without manage", () => {
    state.monitor = monitor(editable);
    renderWithMonitorHost(
      <OnlineEvaluationDetailsScreen />,
      host({ grants: new Set(["evaluations:view"]) }),
    );

    expect(screen.queryByTestId("monitor-details-edit")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Pause Refund within policy" })).toBeDisabled();
  });

  /** @scenario Edit on the details page opens an evaluation set up before the editor there too */
  it("opens one set up before queries in the editor, not the drawer", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = monitor({ ...editable, level: "thread", query: null });
    const fake = host({ grants: new Set(["evaluations:view", "evaluations:manage"]) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    await user.click(screen.getByTestId("monitor-details-edit"));

    expect(fake.navigations).toEqual(["/web-app/online-evaluations/mon_judge/edit"]);
    expect(fake.overlays).toEqual([]);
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

describe("given an experiment-backed evaluation whose experiment is still being looked up", () => {
  /** @scenario Edit waits until it knows where an experiment-backed evaluation is edited */
  it("keeps Edit off and opens nothing", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = monitor({ experimentId: "exp_1" });
    state.experimentsPending = true;
    const fake = host({
      grants: new Set(["evaluations:view", "evaluations:manage", "experiments:view"]),
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    const edit = screen.getByTestId("monitor-details-edit");
    expect(edit).toBeDisabled();
    await user.click(edit);
    expect(fake.overlays).toEqual([]);
    expect(fake.navigations).toEqual([]);
  });
});

describe("given a legacy evaluation and a viewer without experiment access", () => {
  /** @scenario A viewer without experiment access is told why an experiment-backed evaluation cannot be edited */
  it("says editing needs the experiment instead of offering Edit", () => {
    state.monitor = monitor({ experimentId: "exp_1" });
    const fake = host({ grants: new Set(["evaluations:view", "evaluations:manage"]) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    expect(screen.getByTestId("monitor-details-edit-no-access")).toHaveTextContent(
      "Editing this evaluation needs access to its experiment",
    );
    expect(screen.queryByTestId("monitor-details-edit")).toBeNull();
  });
});

describe("given an experiment-backed evaluation whose experiment lookup failed", () => {
  /** @scenario A failed experiment lookup keeps Edit off and offers a retry */
  it("keeps Edit off, says why and looks again on Try again", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitor = monitor({ experimentId: "exp_1" });
    state.experimentsError = new Error("internal_error");
    const fake = host({
      grants: new Set(["evaluations:view", "evaluations:manage", "experiments:view"]),
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    expect(screen.getByTestId("monitor-details-edit")).toBeDisabled();
    const alert = screen.getByTestId("monitor-edit-lookup-error");
    expect(alert).toHaveTextContent("Couldn't check where this evaluation is edited");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(calls.experimentsRefetch).toHaveBeenCalled();
  });
});

describe("given an online evaluation that paused itself", () => {
  /** @scenario "The online evaluation page says why it paused and offers to turn it back on" */
  it("shows the reason and turns it back on from the notice", async () => {
    state.monitor = monitor({
      enabled: false,
      autoPausedAt: new Date(DAY_ONE),
      autoPausedReason:
        "95% of evaluations failed in the last hour (19 of 20). Most common error: The evaluator's model provider rejected its credentials.",
    });
    const user = userEvent.setup();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const notice = screen.getByTestId("monitor-auto-paused-notice");
    expect(within(notice).getByText(/rejected its credentials/)).toBeInTheDocument();
    await user.click(within(notice).getByRole("button", { name: "Turn back on" }));

    expect(calls.toggle).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mon_judge", enabled: true }),
    );
  });

  /** @scenario "The online evaluation page offers to upgrade when the free evals are used up" */
  it("names the used-up free evals and opens Plan & billing from Upgrade plan", async () => {
    state.planFree = true;
    state.monitor = monitor({
      enabled: false,
      autoPausedAt: new Date(DAY_ONE),
      autoPausedReason:
        "100% of evaluations failed in the last hour (10 of 10). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.",
    });
    const user = userEvent.setup();
    const fake = host({
      scope: { organizationId: "org-1" },
      grants: new Set(["evaluations:view", "evaluations:manage", "organization:view"]),
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    const notice = screen.getByTestId("monitor-auto-paused-notice");
    expect(notice).toHaveTextContent("Paused: your free Instant Evals budget is used up");
    expect(within(notice).getByRole("button", { name: "Turn back on" })).toBeInTheDocument();
    await user.click(within(notice).getByRole("button", { name: "Upgrade plan" }));

    expect(fake.navigations).toEqual(["/settings/subscription"]);
  });

  /** @scenario "A pause reads the generic words while the organization's plan is unread" */
  it.each([
    ["is still loading", false],
    ["could not be read", true],
  ])(
    "shows a free-words pause as paused, with no limit and no upgrade, while the plan %s",
    (_name, failed) => {
      state.planFailed = failed;
      state.monitor = monitor({
        enabled: false,
        autoPausedAt: new Date(DAY_ONE),
        autoPausedReason:
          "100% of evaluations failed in the last hour (10 of 10). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.",
      });
      renderWithMonitorHost(
        <OnlineEvaluationDetailsScreen />,
        host({
          scope: { organizationId: "org-1" },
          grants: new Set(["evaluations:view", "evaluations:manage", "organization:view"]),
        }),
      );

      const notice = screen.getByTestId("monitor-auto-paused-notice");
      expect(notice).toHaveTextContent(
        "This online evaluation paused itself100% of evaluations failed in the last hour (10 of 10). Most common error: Your organization used up its Instant Evals budget. Pick another model for this evaluator to keep judging.",
      );
      expect(notice).not.toHaveTextContent(/upgrade|free|Instant Evals limit/i);
      expect(within(notice).queryByRole("button", { name: "Upgrade plan" })).toBeNull();
    },
  );

  /** @scenario "A pause stored with the free words reads right for an organization that now pays" */
  it("gives a paying organization's older pause the limit words and no Upgrade plan", () => {
    state.planFree = false;
    state.monitor = monitor({
      enabled: false,
      autoPausedAt: new Date(DAY_ONE),
      autoPausedReason:
        "100% of evaluations failed in the last hour (10 of 10). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.",
    });
    renderWithMonitorHost(
      <OnlineEvaluationDetailsScreen />,
      host({
        scope: { organizationId: "org-1" },
        grants: new Set(["evaluations:view", "evaluations:manage", "organization:view"]),
      }),
    );

    const notice = screen.getByTestId("monitor-auto-paused-notice");
    expect(notice).toHaveTextContent("Paused: your organization reached its Instant Evals limit");
    expect(notice).toHaveTextContent(/Pick another model .* or contact LangWatch/);
    expect(notice).not.toHaveTextContent(/upgrade|free/i);
    expect(within(notice).queryByRole("button", { name: "Upgrade plan" })).toBeNull();
    expect(within(notice).getByRole("button", { name: "Turn back on" })).toBeInTheDocument();
  });

  it("offers no upgrade when the evaluation paused for another reason", () => {
    state.monitor = monitor({
      enabled: false,
      autoPausedAt: new Date(DAY_ONE),
      autoPausedReason:
        "95% of evaluations failed in the last hour (19 of 20). Most common error: The evaluator's model provider rejected its credentials.",
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const notice = screen.getByTestId("monitor-auto-paused-notice");
    expect(notice).toHaveTextContent("This online evaluation paused itself");
    expect(within(notice).queryByRole("button", { name: "Upgrade plan" })).toBeNull();
  });

  /** @scenario "The online evaluation page says the privacy settings stopped it, and since when" */
  it("says what the privacy settings hide, since when, and turns it back on", async () => {
    state.monitor = monitor({
      enabled: false,
      autoPausedAt: new Date(DAY_ONE),
      autoPausedCause: "monitor_query_refused",
      autoPausedReason:
        "This online evaluation reads trace output, which your privacy settings hide from online evaluations.",
    });
    const user = userEvent.setup();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const notice = screen.getByTestId("monitor-auto-paused-notice");
    expect(notice).toHaveTextContent("Paused: your privacy settings hide what it reads");
    expect(notice).toHaveTextContent(
      /reads trace output, .* Traces from around \d+ \w+, \d\d:\d\d on were not judged\./,
    );
    expect(notice).toHaveTextContent("Change what it reads or the privacy rule");
    await user.click(within(notice).getByRole("button", { name: "Turn back on" }));

    expect(calls.toggle).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mon_judge", enabled: true }),
    );
  });

  it("shows no notice for an evaluation turned off by hand", () => {
    state.monitor = monitor({ enabled: false });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.queryByTestId("monitor-auto-paused-notice")).toBeNull();
  });
});

const latestResult = (overrides: Record<string, unknown> = {}) => ({
  evaluationId: "eval_1",
  traceId: "trace_1",
  traceName: null,
  durationMs: null,
  conversationId: null,
  occurredAt: DAY_ONE + 6 * DAY,
  status: "processed",
  passed: null,
  score: null,
  label: null,
  details: null,
  ...overrides,
});

describe("given an evaluation's latest results", () => {
  /** @scenario "The Results tab lists the latest results with their verdicts" */
  it("lists each with when it ran, its details and its verdict, and opens its trace", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.latest = {
      results: [
        latestResult({
          evaluationId: "eval_fail",
          traceId: "trace_fail",
          passed: false,
          details: "No read back before booking",
        }),
        latestResult({ evaluationId: "eval_pass", traceId: "trace_pass", passed: true }),
      ],
    };
    const fake = host();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

    const rows = within(screen.getByTestId("results-latest")).getAllByTestId("results-latest-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("14 Dec");
    expect(within(rows[0]!).getByTestId("results-latest-detail")).toHaveTextContent(
      "No read back before booking",
    );
    const fail = within(rows[0]!).getByTestId("results-latest-verdict");
    expect(fail).toHaveTextContent("Fail");
    expect(fail).toHaveAttribute("data-palette", "red");
    const pass = within(rows[1]!).getByTestId("results-latest-verdict");
    expect(pass).toHaveTextContent("Pass");
    expect(pass).toHaveAttribute("data-palette", "green");

    await user.click(within(rows[0]!).getByRole("button"));
    expect(fake.overlays).toEqual([
      { drawer: "traceV2Details", params: { traceId: "trace_fail" } },
    ]);
  });

  /** @scenario "A pause stored with the free words reads right for an organization that now pays" */
  it("rewords a paying organization's stored free-evals run error to the limit words", () => {
    state.planFree = false;
    state.latest = {
      results: [
        latestResult({
          status: "error",
          details:
            "Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.",
        }),
      ],
    };
    renderWithMonitorHost(
      <OnlineEvaluationDetailsScreen />,
      host({
        scope: { organizationId: "org-1" },
        grants: new Set(["evaluations:view", "evaluations:manage", "organization:view"]),
      }),
    );

    const detail = screen.getByTestId("results-latest-detail");
    expect(detail).toHaveTextContent("Your organization reached its Instant Evals limit");
    expect(detail).not.toHaveTextContent(/upgrade|free/i);
  });

  it("leaves a judged result's explanation alone, even when it names the free budget", () => {
    state.planFree = false;
    const explanation =
      "Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";
    state.latest = { results: [latestResult({ passed: true, details: explanation })] };
    renderWithMonitorHost(
      <OnlineEvaluationDetailsScreen />,
      host({
        scope: { organizationId: "org-1" },
        grants: new Set(["evaluations:view", "evaluations:manage", "organization:view"]),
      }),
    );

    expect(screen.getByTestId("results-latest-detail")).toHaveTextContent(explanation);
  });

  /** @scenario "A category, scored or skipped result reads as its label, score or reason" */
  it("reads a label, a score and a skip in plain words", () => {
    state.latest = {
      results: [
        latestResult({ evaluationId: "a", label: "billing" }),
        latestResult({ evaluationId: "b", score: 0.82 }),
        latestResult({
          evaluationId: "c",
          status: "skipped",
          details: "Instant Evals skipped this evaluation: nothing_to_judge",
        }),
      ],
    };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const verdicts = screen.getAllByTestId("results-latest-verdict").map((v) => v.textContent);
    expect(verdicts).toEqual(["billing", "0.82", "Skipped"]);
    expect(screen.getByText("Nothing to judge")).toBeInTheDocument();
  });

  /** @scenario "A window where everything was skipped lists the skipped results" */
  it("lists the skipped results under an all-skipped window, and nothing where nothing ran", () => {
    state.results = versionedResults({
      metric: null,
      totals: totals({ skipped: 4 }),
      series: [],
      versions: [],
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByText("All 4 traces skipped")).toBeInTheDocument();
    expect(screen.getByText("Latest results")).toBeInTheDocument();
    cleanup();

    state.results = versionedResults({ metric: null, totals: totals(), series: [], versions: [] });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByText("Nothing judged in this window")).toBeInTheDocument();
    expect(screen.queryByText("Latest results")).toBeNull();
  });

  /** @scenario "A latest read that lists nothing says so, and one that failed offers a retry" */
  it("says nothing was judged, and offers a retry when the read failed with the rest still shown", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("results-latest-empty")).toHaveTextContent(
      "Nothing was judged in this window.",
    );
    cleanup();

    state.latest = null;
    state.latestError = new Error("internal_error");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const banner = screen.getByTestId("results-latest-error");
    expect(banner).toHaveTextContent("Couldn't load the latest results of this online evaluation");
    expect(screen.getByTestId("results-chart")).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Try again" }));
    expect(calls.latestRefetch).toHaveBeenCalled();
  });
});

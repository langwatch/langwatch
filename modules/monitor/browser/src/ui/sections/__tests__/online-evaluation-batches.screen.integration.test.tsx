/**
 * @vitest-environment jsdom
 *
 * The Results tab's Batches section for a batch-level online evaluation: its windows newest
 * first, the empty state before the first one, a failed window and a read that fails.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LATEST_END = Date.UTC(2026, 11, 18, 23);

const { state, calls } = vi.hoisted(() => ({
  state: {
    monitor: null as Record<string, unknown> | null,
    batches: null as Record<string, unknown>[] | null,
    batchesError: null as unknown,
  },
  calls: { batchesQuery: vi.fn(), batchesRefetch: vi.fn() },
}));

type Query = { useQuery: (input: unknown, options: { enabled: boolean }) => unknown };
type Written = { setData: (input: unknown, update: (held: unknown) => unknown) => void };
/** The slice of the monitor client the details page calls for a batch-level evaluation. */
type BatchesClient = {
  useUtils: () => { monitors: { getAllForProject: Written; getById: Written } };
  monitors: {
    getById: { useQuery: () => unknown };
    toggle: { useMutation: () => unknown };
  };
  experiments: { getAllByProjectId: Query };
  evaluations: { getOnlineEvaluationResults: Query; listOnlineEvaluationBatches: Query };
};

vi.mock("../../../behavior/monitor-api.ts", () => {
  const written: Written = { setData: () => {} };
  return {
    monitorApi: createApiFixture<BatchesClient>(
      {
        useUtils: () => ({ monitors: { getAllForProject: written, getById: written } }),
        monitors: createApiFixture<BatchesClient["monitors"]>(
          {
            getById: {
              useQuery: () => ({ data: state.monitor ?? undefined, error: null, isError: false }),
            },
            toggle: { useMutation: () => ({ mutate: () => {} }) },
          },
          "monitorApi.monitors",
        ),
        experiments: createApiFixture<BatchesClient["experiments"]>(
          {
            getAllByProjectId: {
              useQuery: () => ({ data: [], isError: false, error: null, refetch: () => {} }),
            },
          },
          "monitorApi.experiments",
        ),
        evaluations: createApiFixture<BatchesClient["evaluations"]>(
          {
            getOnlineEvaluationResults: {
              useQuery: () => ({ data: undefined, isError: false, error: null, isLoading: false }),
            },
            listOnlineEvaluationBatches: {
              useQuery: (input, options) => {
                if (options.enabled) calls.batchesQuery(input);
                const failed = options.enabled && !!state.batchesError;
                return {
                  data:
                    options.enabled && !failed && state.batches
                      ? { monitorId: "mon_batch", batches: state.batches }
                      : undefined,
                  error: failed ? state.batchesError : null,
                  isError: failed,
                  refetch: calls.batchesRefetch,
                };
              },
            },
          },
          "monitorApi.evaluations",
        ),
      },
      "monitorApi",
    ),
  };
});

const monitor = (overrides: Record<string, unknown> = {}) => ({
  id: "mon_batch",
  name: "Daily refunds",
  checkType: "langevals/llm_boolean",
  level: "batch",
  enabled: true,
  executionMode: "ON_MESSAGE",
  evaluator: null,
  query: "SELECT TraceId FROM traces",
  schedule: { cron: "0 * * * *", timezone: "UTC" },
  ...overrides,
});

const batch = (overrides: Record<string, unknown>) => ({
  periodStart: LATEST_END - HOUR,
  periodEnd: LATEST_END,
  status: "judged",
  matched: 312,
  sent: 312,
  judged: 312,
  capped: 0,
  failed: 0,
  error: null,
  startedAt: LATEST_END + 60_000,
  finishedAt: LATEST_END + 120_000,
  ...overrides,
});

const host = () =>
  new FakeMonitorHost({
    editorEnabled: true,
    timeZone: "UTC",
    params: { monitorId: "mon_batch" },
    grants: new Set(["evaluations:view", "evaluations:manage", "cost:view"]),
  });

beforeAll(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  state.monitor = monitor();
  state.batches = [];
  state.batchesError = null;
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

describe("given a batch-level online evaluation", () => {
  /** @scenario "The Batches section lists windows newest first" */
  it("lists the windows newest first, each from start to end, with N of M judged", () => {
    state.batches = [
      batch({}),
      batch({
        periodStart: LATEST_END - 2 * HOUR,
        periodEnd: LATEST_END - HOUR,
        status: "capped",
        judged: 120,
      }),
      batch({
        periodStart: LATEST_END - 3 * HOUR,
        periodEnd: LATEST_END - 2 * HOUR,
        status: "limited",
        matched: 12_000,
        sent: 10_000,
        judged: 9_800,
      }),
    ];
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(calls.batchesQuery).toHaveBeenCalledWith({
      projectId: "proj-1",
      monitorId: "mon_batch",
      limit: 50,
    });
    const section = screen.getByTestId("results-batches");
    const rows = within(section).getAllByTestId(/^results-batch-\d+$/);
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      `results-batch-${LATEST_END}`,
      `results-batch-${LATEST_END - HOUR}`,
      `results-batch-${LATEST_END - 2 * HOUR}`,
    ]);
    expect(rows[0]).toHaveTextContent("18 Dec, 22:00 to 23:00");
    expect(rows[0]).toHaveTextContent("312 of 312 judged");
    expect(rows[1]).toHaveTextContent("Capped, 120 of 312 judged");
    expect(rows[2]).toHaveTextContent("Limited to the first 10,000 traces, 9,800 of 12,000 judged");
  });

  /** @scenario "The Batches section says when the first batch runs before there is one" */
  it("says the first batch runs within a minute, over the last full day", () => {
    state.monitor = monitor({ schedule: { cron: "0 0 * * *", timezone: "UTC" } });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("results-batches-empty")).toHaveTextContent(
      "No batches yet. The first batch runs within a minute, over the last full day.",
    );
  });

  /** @scenario "A failed window shows its error" */
  it("reads Failed with the error the window stopped on", () => {
    state.batches = [
      batch({
        periodStart: LATEST_END - DAY,
        status: "failed",
        judged: 0,
        error: "The query took too long to read the window.",
      }),
    ];
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const row = screen.getByTestId(`results-batch-${LATEST_END}`);
    expect(row).toHaveTextContent("Failed");
    expect(within(row).getByTestId("results-batch-error")).toHaveTextContent(
      "The query took too long to read the window.",
    );
  });

  /** @scenario "The Batches section shows a failure to load with a retry" */
  it("shows the error with Try again, which reads the batches again", async () => {
    state.batchesError = new Error("boom");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const alert = screen.getByTestId("results-batches-error");
    await userEvent.setup().click(within(alert).getByRole("button", { name: "Try again" }));
    expect(calls.batchesRefetch).toHaveBeenCalled();
    expect(screen.queryByTestId("results-batches")).toBeNull();
  });
});

describe("given a trace-level online evaluation", () => {
  /** @scenario "A trace-level evaluation has no Batches section" */
  it("shows no Batches section and never reads batches", () => {
    state.monitor = monitor({ level: "trace", schedule: null });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("monitor-details-facts")).toBeInTheDocument();
    expect(screen.queryByTestId("results-batches")).toBeNull();
    expect(calls.batchesQuery).not.toHaveBeenCalled();
  });
});

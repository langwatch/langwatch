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
    heldOnError: false,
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
    getPiiCheckTerms: { useQuery: () => unknown };
    toggle: { useMutation: () => unknown };
  };
  experiments: { getAllByProjectId: Query };
  plan: { getActivePlan: Query };
  evaluations: {
    getOnlineEvaluationResults: Query;
    availableEvaluators: Query;
    listOnlineEvaluationSummaries: Query;
    listOnlineEvaluationBatches: Query;
    listOnlineEvaluationTopics: Query;
  };
};

vi.mock("../../../behavior/use-online-evaluation-backfill.ts", () => ({
  useOnlineEvaluationBackfill: () => ({ state: { data: undefined }, start: {}, stop: {} }),
}));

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
            getPiiCheckTerms: { useQuery: () => ({ data: undefined, isError: false }) },
            toggle: { useMutation: () => ({ mutate: () => {} }) },
          },
          "monitorApi.monitors",
        ),
        plan: { getActivePlan: { useQuery: () => ({ data: undefined }) } },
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
            availableEvaluators: { useQuery: () => ({ data: undefined, isError: false }) },
            listOnlineEvaluationSummaries: { useQuery: () => ({ data: undefined }) },
            listOnlineEvaluationTopics: {
              useQuery: () => ({ data: undefined, isError: false, error: null, isLoading: false }),
            },
            getOnlineEvaluationResults: {
              useQuery: () => ({ data: undefined, isError: false, error: null, isLoading: false }),
            },
            listOnlineEvaluationBatches: {
              useQuery: (input, options) => {
                if (options.enabled) calls.batchesQuery(input);
                const failed = options.enabled && !!state.batchesError;
                // A failed first read holds no rows; a failed refetch keeps the ones it had.
                const held = options.enabled && (!failed || state.heldOnError) && state.batches;
                return {
                  data: held ? { monitorId: "mon_batch", batches: state.batches } : undefined,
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
  skipped: 0,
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
  state.heldOnError = false;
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
    expect(rows[2]).toHaveTextContent("Limited, 9,800 of 12,000 judged");
  });

  /** @scenario "The Batches section heads its counts with what the batch judges" */
  it.each([
    ["SELECT TraceId FROM traces", "Traces"],
    ["SELECT ConversationId FROM conversations", "Conversations"],
  ])("heads the counts of %s with %s", (query, header) => {
    state.monitor = monitor({ query });
    state.batches = [batch({})];
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const section = screen.getByTestId("results-batches");
    const headers = within(section).getAllByRole("columnheader");
    expect(headers.map(({ textContent }) => textContent)).toEqual(["Window", "Status", header]);
  });

  /** @scenario "The Batches section heads its counts with what the batch judges" */
  it("heads the counts with what each window ran on, not what the query reads now", () => {
    state.monitor = monitor({ query: "SELECT ConversationId FROM conversations" });
    state.batches = [batch({ item: "trace" })];
    const { unmount } = renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByRole("columnheader", { name: "Traces" })).toBeInTheDocument();
    unmount();

    state.batches = [batch({}), batch({ periodEnd: LATEST_END - DAY, item: "trace" })];
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByRole("columnheader", { name: "Traces or conversations" })).toBeVisible();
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
  it("shows a Failed badge with the reason the window stopped as its line", () => {
    state.batches = [
      batch({
        periodStart: LATEST_END - DAY,
        status: "failed",
        judged: 0,
        error: "Took longer than an hour",
      }),
    ];
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const row = screen.getByTestId(`results-batch-${LATEST_END}`);
    expect(within(row).getByText("Failed")).toBeInTheDocument();
    expect(within(row).getByTestId("results-batch-line")).toHaveTextContent(
      /^Took longer than an hour$/,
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

  /** @scenario "A failed refresh of the Batches section keeps the windows it shows" */
  it("keeps the loaded windows under the error when a refetch fails", () => {
    state.batches = [batch({})];
    state.batchesError = new Error("boom");
    state.heldOnError = true;
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const alert = screen.getByTestId("results-batches-error");
    const section = screen.getByTestId("results-batches");
    expect(within(section).getByTestId(`results-batch-${LATEST_END}`)).toHaveTextContent(
      "312 of 312 judged",
    );
    expect(alert.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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

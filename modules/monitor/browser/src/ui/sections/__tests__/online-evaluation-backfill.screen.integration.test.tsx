/**
 * @vitest-environment jsdom
 *
 * Backfill on an online evaluation's details page: what a member reads before starting one, what
 * starting sends, the progress card, stopping it, and when it is off.
 * @see modules/monitor/specs/online-evaluation-backfill-screens.feature
 */
import type {
  OnlineEvaluationBackfill,
  OnlineEvaluationBackfillPreview,
  OnlineEvaluationBackfillState,
} from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const DAY = 24 * 60 * 60 * 1000;
const MONITOR_ID = "mon_backfill";

const { held, calls } = vi.hoisted(() => ({
  held: {
    state: { backfill: null, refusal: null } as unknown,
    stateError: null as unknown,
    preview: null as unknown,
    started: null as unknown,
    /** Set, a start is refused with it. */
    startRefusal: null as unknown,
    startError: null as unknown,
    stopped: null as unknown,
    monitorEnabled: true,
    results: undefined as unknown,
    listeners: new Set<() => void>(),
  },
  calls: {
    preview: vi.fn(),
    countAgain: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    readAgain: vi.fn(),
    latestRefresh: vi.fn(),
  },
}));

type MutationOptions = {
  onSuccess?: (result: unknown, input?: unknown) => void;
  onError?: (error: unknown) => void;
};
type Mutation = {
  useMutation: (options: MutationOptions) => {
    mutate: (input: unknown, options?: MutationOptions) => void;
    reset: () => void;
    isPending: boolean;
    error: unknown;
  };
};
type Query = {
  useQuery: (
    input: unknown,
    options: { enabled: boolean; refetchInterval?: () => number | false },
  ) => unknown;
};
/** The slice of the monitor client the details page calls for a trace-level evaluation. */
type BackfillClient = {
  useUtils: () => unknown;
  monitors: {
    getById: { useQuery: () => unknown };
    getPiiCheckTerms: { useQuery: () => unknown };
    toggle: Mutation;
  };
  experiments: { getAllByProjectId: Query };
  plan: { getActivePlan: Query };
  evaluations: {
    getOnlineEvaluationResults: Query;
    availableEvaluators: Query;
    listOnlineEvaluationSummaries: Query;
    listOnlineEvaluationLatestResults: Query;
    listOnlineEvaluationBatches: Query;
    listOnlineEvaluationTopics: Query;
    getOnlineEvaluationBackfill: Query;
    previewOnlineEvaluationBackfill: Query;
    startOnlineEvaluationBackfill: Mutation;
    stopOnlineEvaluationBackfill: Mutation;
  };
};

vi.mock("../../../behavior/monitor-api.ts", () => {
  const answered = (data: unknown) => ({
    data,
    dataUpdatedAt: Date.now(),
    error: null,
    isError: false,
    isLoading: false,
    refetch: () => {},
  });
  const subscribe = (listener: () => void) => {
    held.listeners.add(listener);
    return () => held.listeners.delete(listener);
  };
  /** Answers at once with what the test holds for it. */
  const mutation = (call: (input: unknown) => void, result: () => unknown): Mutation => ({
    useMutation: (options) => ({
      isPending: false,
      error: useSyncExternalStore(subscribe, () => (call === calls.start ? held.startError : null)),
      reset: () => {},
      mutate: (input, own) => {
        call(input);
        if (call === calls.start && held.startRefusal) {
          held.startError = held.startRefusal;
          for (const listener of held.listeners) listener();
          own?.onError?.(held.startRefusal);
          return;
        }
        options.onSuccess?.(result());
        own?.onSuccess?.(result());
      },
    }),
  });
  const monitor = () => ({
    id: "mon_backfill",
    name: "Answers the question",
    checkType: "langevals/llm_boolean",
    level: "trace",
    enabled: held.monitorEnabled,
    executionMode: "ON_MESSAGE",
    evaluator: null,
    query: "SELECT TraceId FROM traces",
  });
  return {
    monitorApi: createApiFixture<BackfillClient>(
      {
        useUtils: () => ({
          monitors: { getAllForProject: { setData: () => {} }, getById: { setData: () => {} } },
          evaluations: {
            getOnlineEvaluationBackfill: {
              setData: (_key: unknown, update: (state: unknown) => unknown) => {
                held.state = update(held.state);
                for (const listener of held.listeners) listener();
              },
              // The server refuses a paused evaluation only.
              invalidate: () => {
                held.state = { backfill: null, refusal: held.monitorEnabled ? null : "off" };
                for (const listener of held.listeners) listener();
              },
            },
          },
        }),
        monitors: {
          getById: { useQuery: () => answered(monitor()) },
          getPiiCheckTerms: { useQuery: () => answered(undefined) },
          toggle: {
            useMutation: (options) => ({
              isPending: false,
              error: null,
              reset: () => {},
              mutate: (input) => {
                held.monitorEnabled = (input as { enabled: boolean }).enabled;
                options.onSuccess?.(undefined, input);
              },
            }),
          },
        },
        experiments: { getAllByProjectId: { useQuery: () => answered([]) } },
        plan: { getActivePlan: { useQuery: () => answered(undefined) } },
        evaluations: {
          getOnlineEvaluationResults: { useQuery: () => answered(held.results) },
          listOnlineEvaluationLatestResults: {
            useQuery: (_input, options) => {
              calls.latestRefresh(options.refetchInterval?.());
              return answered({ results: [] });
            },
          },
          listOnlineEvaluationBatches: { useQuery: () => answered(undefined) },
          availableEvaluators: { useQuery: () => answered(undefined) },
          listOnlineEvaluationSummaries: { useQuery: () => answered(undefined) },
          listOnlineEvaluationTopics: { useQuery: () => answered(undefined) },
          getOnlineEvaluationBackfill: {
            useQuery: () => {
              const state = useSyncExternalStore(subscribe, () => held.state);
              if (held.stateError === null) return answered(state);
              const failed = { error: held.stateError, isError: true, refetch: calls.readAgain };
              return { ...answered(undefined), ...failed };
            },
          },
          previewOnlineEvaluationBackfill: {
            useQuery: (input, options) => {
              if (options.enabled) calls.preview(input);
              const answer = answered(options.enabled ? held.preview : undefined);
              return { ...answer, refetch: calls.countAgain };
            },
          },
          startOnlineEvaluationBackfill: mutation(calls.start, () => held.started),
          stopOnlineEvaluationBackfill: mutation(calls.stop, () => held.stopped),
        },
      },
      "monitorApi",
    ),
  };
});

const preview = (
  overrides: Partial<OnlineEvaluationBackfillPreview> = {},
): OnlineEvaluationBackfillPreview => ({
  from: Date.now() - 30 * DAY,
  to: Date.now(),
  revision: "1:3",
  unit: "trace",
  storedTraces: 4_000,
  toJudge: { count: 1_200, precision: "exact" },
  alreadyJudged: 300,
  mostlyJudgedByAnotherVersion: false,
  paysJudge: true,
  costPerCallUsd: 0.002,
  estimatedCostUsd: 2.4,
  isOverLimit: false,
  ...overrides,
});

const running = (overrides: Partial<OnlineEvaluationBackfill> = {}): OnlineEvaluationBackfill => ({
  id: "backfill_1",
  status: "running",
  stopReason: null,
  stopDetail: null,
  from: Date.UTC(2026, 10, 1),
  to: Date.UTC(2026, 11, 1),
  reachedAt: Date.UTC(2026, 10, 20),
  expected: 1_200,
  alreadyJudged: 300,
  sent: 500,
  judged: 480,
  skipped: 0,
  failed: 0,
  spentUsd: 0.96,
  limitUsd: 2.88,
  startedAt: Date.now() - 60_000,
  finishedAt: null,
  ...overrides,
});

const holds = (state: Partial<OnlineEvaluationBackfillState>) => {
  held.state = { backfill: null, refusal: null, ...state };
};

const MANAGER = ["evaluations:view", "evaluations:manage", "cost:view", "traces:view"];

const openPage = (grants: string[] = MANAGER) =>
  renderWithMonitorHost(
    <OnlineEvaluationDetailsScreen />,
    new FakeMonitorHost({
      editorEnabled: true,
      timeZone: "UTC",
      params: { monitorId: MONITOR_ID },
      grants: new Set(grants),
    }),
  );

async function openBackfill() {
  const user = userEvent.setup();
  openPage();
  await user.click(screen.getByTestId("monitor-details-backfill"));
  return { user, dialog: await screen.findByTestId("backfill-dialog") };
}

beforeAll(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  holds({});
  held.stateError = null;
  held.monitorEnabled = true;
  held.results = undefined;
  held.startRefusal = null;
  held.startError = null;
  held.preview = preview();
  held.started = running({ reachedAt: null, sent: 0, judged: 0, spentUsd: 0 });
  held.stopped = running({ status: "stopped", stopReason: "user", finishedAt: Date.now() });
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

describe("given an evaluation of new traces", () => {
  /** @scenario "A member sees the count and the cost before starting a backfill" */
  it("shows the count and the cost, then starts with what the member confirmed", async () => {
    const { user, dialog } = await openBackfill();

    const day = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
    const from = Date.parse(`${day}T00:00:00Z`);
    expect(within(dialog).getByTestId("backfill-from")).toHaveValue(day);
    expect(calls.preview).toHaveBeenLastCalledWith({
      projectId: expect.any(String),
      monitorId: MONITOR_ID,
      from,
    });
    expect(within(dialog).getByTestId("backfill-count")).toHaveTextContent("1,200 traces");
    expect(within(dialog).getByTestId("backfill-cost")).toHaveTextContent("About $2.40");
    expect(dialog).toHaveTextContent("300 traces already have a result and are left as is.");
    const amount = within(dialog).getByTestId("backfill-amount");
    expect(amount).toHaveValue("2.88");

    await user.clear(amount);
    await user.type(amount, "2.50");
    await user.click(within(dialog).getByTestId("backfill-start"));

    expect(calls.start).toHaveBeenCalledExactlyOnceWith({
      projectId: expect.any(String),
      monitorId: MONITOR_ID,
      from,
      expected: 1_200,
      revision: "1:3",
      limitUsd: 2.5,
    });
    await waitFor(() => expect(screen.queryByTestId("backfill-dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("backfill-line")).toHaveTextContent("Starting");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  });

  /** @scenario "A backfill of an evaluation that changed meanwhile is counted again" */
  it("counts again and says so when the evaluation changed since the preview", async () => {
    held.startRefusal = {
      data: {
        error: {
          code: "online_evaluation_backfill_changed",
          httpStatus: 409,
          fault: "customer",
          retryable: false,
          meta: {},
          reasons: [],
        },
      },
    };
    const { user, dialog } = await openBackfill();

    await user.click(within(dialog).getByTestId("backfill-start"));

    expect(calls.countAgain).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveTextContent("It was edited after its traces were counted.");
    expect(within(dialog).getByTestId("backfill-start")).toBeEnabled();
  });

  /** @scenario "A member is told when most traces are judged again" */
  it("says when most of them are judged again", async () => {
    held.preview = preview({ mostlyJudgedByAnotherVersion: true });
    const { dialog } = await openBackfill();

    expect(dialog).toHaveTextContent(
      "Most of these traces have a good result from an earlier version. They are judged again because the evaluation changed.",
    );
  });

  /** @scenario "A judge with no known price needs an amount and says so" */
  it("needs an amount when the price is not known", async () => {
    held.preview = preview({ costPerCallUsd: null, estimatedCostUsd: null });
    const { user, dialog } = await openBackfill();

    expect(within(dialog).getByTestId("backfill-cost")).toHaveTextContent("Not known");
    expect(dialog).toHaveTextContent("A judge that reports no cost is not stopped by the amount.");
    await user.click(within(dialog).getByTestId("backfill-start"));
    expect(dialog).toHaveTextContent("Enter an amount above $0");
    expect(calls.start).not.toHaveBeenCalled();

    await user.type(within(dialog).getByTestId("backfill-amount"), "5");
    await user.click(within(dialog).getByTestId("backfill-start"));
    expect(calls.start).toHaveBeenCalledWith(expect.objectContaining({ limitUsd: 5 }));
  });

  /** @scenario "An evaluation that pays no judge asks for no amount" */
  it("asks for no amount when judging is free", async () => {
    held.preview = preview({ paysJudge: false, costPerCallUsd: 0, estimatedCostUsd: 0 });
    const { user, dialog } = await openBackfill();

    expect(within(dialog).getByTestId("backfill-cost")).toHaveTextContent("Free");
    expect(within(dialog).queryByTestId("backfill-amount")).not.toBeInTheDocument();
    await user.click(within(dialog).getByTestId("backfill-start"));
    expect(calls.start).toHaveBeenCalledWith(expect.objectContaining({ limitUsd: null }));
  });

  /** @scenario "Nothing left to judge cannot be started" */
  it("cannot be started when none is left to judge", async () => {
    held.preview = preview({
      toJudge: { count: 0, precision: "exact" },
      estimatedCostUsd: 0,
    });
    const { dialog } = await openBackfill();

    expect(within(dialog).getByTestId("backfill-empty")).toHaveTextContent(
      "No trace from this date is left to judge.",
    );
    expect(within(dialog).getByTestId("backfill-start")).toBeDisabled();
  });
});

describe("given a running backfill", () => {
  beforeEach(() => holds({ backfill: running() }));

  /** @scenario "A running backfill shows how far it got and can be stopped" */
  it("shows how far it got, and stops", async () => {
    const user = userEvent.setup();
    openPage();

    expect(screen.getByTestId("backfill-line")).toHaveTextContent(
      "480 of about 1,200 judged · back to 20 Nov · $0.96 of $2.88 spent",
    );
    expect(screen.getByTestId("monitor-details-backfill")).toBeDisabled();

    await user.click(screen.getByTestId("backfill-stop"));

    expect(calls.stop).toHaveBeenCalledExactlyOnceWith({
      projectId: expect.any(String),
      monitorId: MONITOR_ID,
      backfillId: "backfill_1",
    });
    expect(screen.getByTestId("backfill-reason")).toHaveTextContent("It was stopped.");
    expect(screen.queryByTestId("backfill-stop")).not.toBeInTheDocument();
    expect(screen.getByTestId("monitor-details-backfill")).toBeEnabled();
  });

  /** @scenario "The latest results follow a backfill" */
  it("reads the latest results again as long as it adds to them", () => {
    const totals = {
      runs: 2,
      errors: 0,
      skipped: 0,
      passed: 2,
      passCount: 2,
      matched: 0,
      passRate: 1,
      scoreCount: 0,
      meanScore: null,
      labels: [],
      costUsd: 0,
    };
    const start = Date.UTC(2026, 11, 1);
    held.results = {
      monitorId: MONITOR_ID,
      window: { start, end: start + 7 * DAY, timeZone: "UTC", granularity: "day" },
      metric: "pass_rate",
      totals,
      series: [{ ...totals, start }],
      versions: [],
      scoreHistogram: null,
    };

    openPage();
    expect(calls.latestRefresh).toHaveBeenLastCalledWith(10_000);

    cleanup();
    holds({});
    openPage();
    expect(calls.latestRefresh).toHaveBeenLastCalledWith(false);
  });

  /** @scenario "A member who may not start a backfill sees only its progress" */
  it("shows a viewer the progress alone", () => {
    openPage(["evaluations:view"]);

    expect(screen.getByTestId("backfill-line")).toHaveTextContent("480 of about 1,200 judged");
    expect(screen.queryByTestId("monitor-details-backfill")).not.toBeInTheDocument();
    expect(screen.queryByTestId("backfill-stop")).not.toBeInTheDocument();
  });
});

describe("given a backfill that ended", () => {
  afterEach(() => vi.useRealTimers());

  /** @scenario "The card of an ended backfill goes after a week, also on a page left open" */
  it("takes its card away once a read finds it ended over a week ago", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
    const backfill = running({ status: "done", finishedAt: Date.now() });
    holds({ backfill });
    openPage();
    expect(screen.getByTestId("backfill-line")).toBeInTheDocument();

    vi.setSystemTime(Date.now() + 8 * DAY);
    act(() => {
      holds({ backfill });
      for (const listener of held.listeners) listener();
    });

    expect(screen.queryByTestId("backfill-line")).not.toBeInTheDocument();
  });
});

describe("given a backfill that cannot be read", () => {
  /** @scenario "A backfill that cannot be read offers a retry" */
  it("says so and reads it again on Retry", async () => {
    held.stateError = new Error("the read failed");
    const user = userEvent.setup();
    openPage();

    expect(screen.getByText("Couldn't load the backfill")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /retry|try again/i }));

    expect(calls.readAgain).toHaveBeenCalledTimes(1);
  });
});

describe("given a paused evaluation", () => {
  /** @scenario "An evaluation that cannot be backfilled says why" */
  it("turns Backfill off and says to resume the evaluation", () => {
    holds({ refusal: "off" });
    openPage();

    const button = screen.getByTestId("monitor-details-backfill");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "Resume the evaluation to backfill it");
  });

  /** @scenario "Backfill turns on once the evaluation is resumed" */
  it("turns Backfill on once the evaluation is resumed", async () => {
    held.monitorEnabled = false;
    holds({ refusal: "off" });
    const user = userEvent.setup();
    openPage();

    await user.click(screen.getByRole("checkbox", { name: "Resume Answers the question" }));

    expect(screen.getByTestId("monitor-details-backfill")).toBeEnabled();
  });
});

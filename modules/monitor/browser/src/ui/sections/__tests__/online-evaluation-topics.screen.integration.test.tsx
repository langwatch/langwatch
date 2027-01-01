/**
 * @vitest-environment jsdom
 *
 * The Results tab of a topic clustering evaluation: the Topics card, its Resolved column and
 * outcome picker, the drill-down into a topic's traces, and a failed topics read.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */

import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const DAY_ONE = Date.UTC(2026, 11, 7, 23, 0);

const { state, calls } = vi.hoisted(() => ({
  state: {
    topics: null as Record<string, unknown> | null,
    topicsError: null as unknown,
    keepsTopicsOnError: false,
  },
  calls: { topicsQuery: vi.fn(), topicsRefetch: vi.fn() },
}));

type Query = { useQuery: (input: unknown, options: { enabled: boolean }) => unknown };
type TopicsClient = {
  useUtils: () => unknown;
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

const answered = (data: unknown) => ({
  data,
  error: null,
  isError: false,
  isLoading: false,
  refetch: vi.fn(),
});

/** Overlapping windows judged the 10 conversations three times. */
const labelTotals = {
  runs: 30,
  errors: 0,
  skipped: 0,
  passed: 0,
  passCount: 0,
  matched: 0,
  passRate: null,
  scoreCount: 0,
  meanScore: null,
  labels: [{ label: "Refund requests", count: 4, share: 0.4, grouped: false }],
  costUsd: 0.3,
};

const RESULTS = {
  monitorId: "mon_topics",
  window: {
    start: DAY_ONE,
    end: DAY_ONE + 7 * DAY,
    timeZone: "Europe/Amsterdam",
    granularity: "day",
  },
  metric: "label",
  totals: labelTotals,
  series: [{ ...labelTotals, start: DAY_ONE }],
  versions: [],
  scoreHistogram: null,
};

const MONITOR = {
  id: "mon_topics",
  name: "Weekly topics",
  checkType: "langwatch/topic_clustering",
  level: "batch",
  query: "SELECT TraceId, ConversationId FROM conversations",
  schedule: { cron: "0 0 * * 1", timezone: "Europe/Amsterdam" },
  enabled: true,
  executionMode: "ON_MESSAGE",
  experimentId: null,
  evaluator: {
    id: "evaluator_topics",
    type: "evaluator",
    config: { evaluatorType: "langwatch/topic_clustering", settings: {} },
  },
};

const RESOLUTION = { monitorId: "mon_resolved", name: "Resolved the request", sharedItems: 8 };
const ESCALATION = { monitorId: "mon_escalated", name: "Not escalated", sharedItems: 2 };

function topicsRead({ withOutcome }: { withOutcome: boolean }) {
  return {
    monitorId: "mon_topics",
    totalItems: 10,
    conversationItems: 10,
    topics: [
      {
        name: "Refund requests",
        items: 4,
        share: 0.4,
        resolved: withOutcome ? { share: 0.75, passed: 3, judged: 4 } : null,
      },
      {
        name: "Billing",
        items: 4,
        share: 0.4,
        resolved: withOutcome ? { share: 1, passed: 4, judged: 4 } : null,
      },
      { name: "Other", items: 2, share: 0.2, resolved: null },
    ],
    outcome: withOutcome ? RESOLUTION : null,
    outcomes: withOutcome ? [RESOLUTION, ESCALATION] : [],
  };
}

vi.mock("../../../behavior/use-online-evaluation-backfill.ts", () => ({
  useOnlineEvaluationBackfill: () => ({ state: { data: undefined }, start: {}, stop: {} }),
}));

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: createApiFixture<TopicsClient>(
    {
      useUtils: () => ({}),
      monitors: {
        getById: { useQuery: () => answered(MONITOR) },
        getPiiCheckTerms: { useQuery: () => answered(undefined) },
        toggle: { useMutation: () => ({ mutate: vi.fn() }) },
      },
      experiments: { getAllByProjectId: { useQuery: () => answered([]) } },
      plan: { getActivePlan: { useQuery: () => ({ data: undefined }) } },
      evaluations: {
        getOnlineEvaluationResults: { useQuery: () => answered(RESULTS) },
        availableEvaluators: { useQuery: () => answered(undefined) },
        listOnlineEvaluationSummaries: { useQuery: () => answered({ evaluations: [] }) },
        listOnlineEvaluationBatches: {
          useQuery: () => answered({ monitorId: "mon_topics", batches: [] }),
        },
        listOnlineEvaluationTopics: {
          useQuery: (input, options) => {
            if (options.enabled) calls.topicsQuery(input);
            return {
              data:
                state.topicsError && !state.keepsTopicsOnError
                  ? undefined
                  : (state.topics ?? undefined),
              error: state.topicsError,
              isError: !!state.topicsError,
              isLoading: false,
              refetch: calls.topicsRefetch,
            };
          },
        },
      },
    },
    "monitorApi",
  ),
}));

const host = () =>
  new FakeMonitorHost({
    editorEnabled: true,
    params: { monitorId: "mon_topics" },
    grants: new Set(["evaluations:view", "cost:view"]),
  });

beforeAll(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  state.topics = topicsRead({ withOutcome: true });
  state.topicsError = null;
  state.keepsTopicsOnError = false;
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

const rows = () => screen.getAllByTestId("results-topic-row");

describe("given a topic clustering evaluation", () => {
  describe("when the member opens its Results tab", () => {
    /** @scenario "The Results tab of a topic clustering evaluation lists its topics" */
    it("lists each topic with its share bar and share, Other last, with no daily chart", () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(calls.topicsQuery).toHaveBeenCalledWith({
        projectId: "proj-1",
        monitorId: "mon_topics",
        start: DAY_ONE,
        end: DAY_ONE + 7 * DAY,
      });
      const card = screen.getByTestId("results-topics");
      expect(within(card).getByText("Topics")).toBeInTheDocument();
      expect(rows().map((row) => row.textContent)).toEqual([
        expect.stringMatching(/^Refund requests.*40%/),
        expect.stringMatching(/^Billing.*40%/),
        expect.stringMatching(/^Other.*20%/),
      ]);
      expect(screen.queryByTestId("results-label-share")).not.toBeInTheDocument();
      expect(screen.queryByTestId("results-chart")).not.toBeInTheDocument();
    });
  });

  describe("when its windows overlap and judged each conversation more than once", () => {
    /** @scenario "The Results tab of a topic clustering evaluation counts each conversation once" */
    it("names its kind and counts the Topics card's conversations in the tiles", () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(screen.getByText("Topic clustering")).toBeInTheDocument();
      expect(screen.queryByText("Specialised model")).not.toBeInTheDocument();
      const headline = screen.getByTestId("results-headline");
      expect(headline).toHaveTextContent(/^Topics2/);
      expect(headline).toHaveTextContent("largest Refund requests, 40% of 10 conversations");
      expect(screen.getByTestId("results-runs")).toHaveTextContent(/^Judged10/);
    });
  });

  describe("when another evaluation with a verdict shares conversations", () => {
    /** @scenario "The topics card shows Resolved from the outcome evaluation and lets the member change it" */
    it("reads Resolved from the outcome, and a new pick reads the topics with it", async () => {
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(screen.getByTestId("topics-resolved-from")).toHaveTextContent(
        "from: Resolved the request",
      );
      const resolved = screen.getAllByTestId("results-topic-resolved");
      expect(resolved.map((cell) => cell.textContent)).toEqual(["75%", "100%", "No verdict"]);

      await userEvent.selectOptions(screen.getByTestId("topics-outcome-picker"), "mon_escalated");
      expect(calls.topicsQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ outcomeMonitorId: "mon_escalated" }),
      );
    });
  });

  describe("when no evaluation with a verdict shares conversations", () => {
    /** @scenario "Without an outcome the topics card hides Resolved" */
    it("shows no Resolved column and no outcome picker", () => {
      state.topics = topicsRead({ withOutcome: false });
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(rows()).toHaveLength(3);
      expect(screen.queryByTestId("topics-resolved")).toBeNull();
      expect(screen.queryByTestId("results-topic-resolved")).toBeNull();
      expect(screen.queryByTestId("topics-outcome-picker")).toBeNull();
    });
  });

  describe("when the member clicks a topic", () => {
    /** @scenario "Clicking a topic opens the traces filtered to it" */
    it("opens the traces filtered to this evaluation's label, reaching back one weekly window and its catch-up weeks", async () => {
      const fake = host();
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, fake);

      await userEvent.click(within(rows()[0]!).getByTestId("results-topic-link"));

      const [to] = fake.navigations;
      expect(to).toMatch(/^\/[^/]+\/traces#all-traces\?/);
      const params = new URLSearchParams(to?.split("#all-traces?")[1]);
      expect(params.get("q")).toBe(
        `(evaluator:mon_topics AND evaluatorLabel:"Refund requests" AND evaluatorRunAt:>=${DAY_ONE} AND evaluatorRunAt:<${DAY_ONE + 7 * DAY})`,
      );
      expect(params.get("from")).toBe(String(DAY_ONE - 8 * 7 * DAY - HOUR));
      expect(params.get("to")).toBe(String(DAY_ONE + 7 * DAY));
    });
  });

  describe("when the topics read fails", () => {
    /** @scenario "A topics read that fails says so and offers to retry" */
    it("says the topics could not be loaded and retries on request", async () => {
      state.topicsError = new Error("boom");
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      const alert = screen.getByTestId("results-topics-error");
      expect(alert).toHaveTextContent("Couldn't load the topics of this online evaluation");
      await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
      expect(calls.topicsRefetch).toHaveBeenCalled();
      expect(screen.getByTestId("results-headline")).toHaveTextContent("Unavailable");
      expect(screen.getByTestId("results-runs")).toHaveTextContent("Unavailable");
    });

    /** @scenario "A topics refetch that fails keeps the topics already shown" */
    it("keeps the topics it had under the error", () => {
      state.topicsError = new Error("boom");
      state.keepsTopicsOnError = true;
      renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

      expect(screen.getByTestId("results-topics-error")).toBeInTheDocument();
      expect(rows()).toHaveLength(3);
    });
  });
});

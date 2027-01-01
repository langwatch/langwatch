/**
 * @vitest-environment jsdom
 *
 * Tests the online evaluations list while the editor is on: each row's last seven days, runs,
 * cost a day, cap and status, and the way to its Results tab.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 * @see modules/monitor/specs/monitor-model-shutdown-notice.feature
 */

import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationsScreen from "../online-evaluations.screen.tsx";

const { state, calls } = vi.hoisted(() => ({
  state: {
    monitors: [] as Record<string, unknown>[],
    terms: { kind: "charged", pausedUntil: null } as {
      kind: string;
      monthlyMaximumNanoUsd?: number | null;
      pausedUntil: number | null;
    },
    piiUnavailable: undefined as Record<string, unknown> | undefined,
    evaluatorsLoading: false,
    summaries: [] as Record<string, unknown>[],
    summariesError: false,
    summariesLoading: false,
    summariesHeld: false,
    toggleError: null as unknown,
    /** When the week was last read, which a page shows again through its listeners. */
    summariesReadAt: 0,
    listeners: new Set<() => void>(),
  },
  calls: {
    summariesQuery: vi.fn(),
    summariesRefetch: vi.fn(),
    performanceQuery: vi.fn(),
    toggle: vi.fn(),
    accept: vi.fn(),
    written: vi.fn(),
  },
}));

type Written = {
  setData: (input: unknown, update: (held: unknown) => unknown) => void;
  invalidate: () => void;
};
/** The cache writes the list's status switch makes, and nothing more. */
type ListUtils = {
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

/** Records what a cache write leaves behind, applied to what the cache held. */
const writtenTo = ({ name, held }: { name: string; held: unknown }): Written => ({
  invalidate: () => {},
  setData: (input, update) => calls.written(name, input, update(held)),
});

vi.mock("../../../behavior/monitor-api.ts", () => {
  const mutation = (spy: (input: unknown) => unknown, failure: () => unknown = () => null) => ({
    useMutation: (options?: {
      onSuccess?: (result: unknown, input: unknown) => void;
      onError?: (error: unknown) => void;
    }) => ({
      isPending: false,
      mutate: (input: unknown) => {
        spy(input);
        const error = failure();
        if (error) options?.onError?.(error);
        else options?.onSuccess?.(undefined, input);
      },
    }),
  });

  const subscribe = (listener: () => void) => {
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  };

  return {
    monitorApi: {
      useUtils: () =>
        createApiFixture<ListUtils>(
          {
            monitors: createApiFixture<ListUtils["monitors"]>(
              {
                getAllForProject: writtenTo({
                  name: "getAllForProject",
                  held: [{ id: "mon_judge", enabled: true }],
                }),
                getPiiCheckTerms: { invalidate: () => {}, setData: () => {} },
                getById: writtenTo({ name: "getById", held: { id: "mon_judge", enabled: true } }),
              },
              "utils.monitors",
            ),
            evaluations: {
              getOnlineEvaluationBackfill: { invalidate: () => {} },
              availableEvaluators: { invalidate: () => {} },
            },
          },
          "utils",
        ),
      plan: { getActivePlan: { useQuery: () => ({ data: undefined }) } },
      currency: {
        billedCurrency: { useQuery: () => ({ data: undefined, isLoading: false }) },
        detectCurrency: { useQuery: () => ({ data: { currency: "USD" }, isLoading: false }) },
      },
      monitors: {
        getAllForProject: {
          useQuery: () => ({
            data: state.monitors,
            isLoading: false,
            isError: false,
            isSuccess: true,
            refetch: () => {},
          }),
        },
        getPiiCheckTerms: {
          useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => ({
            data: enabled ? state.terms : undefined,
            isError: false,
          }),
        },
        acceptPiiChecksPrice: {
          useMutation: () => ({ isPending: false, mutateAsync: async () => calls.accept() }),
        },
        toggle: mutation(calls.toggle, () => state.toggleError),
        delete: mutation(vi.fn()),
        copy: mutation(vi.fn()),
      },
      evaluations: {
        availableEvaluators: {
          useQuery: () => ({
            data: state.evaluatorsLoading
              ? undefined
              : { "presidio/pii_detection": { unavailable: state.piiUnavailable } },
          }),
        },
        getMonitorPerformanceForProject: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            if (options.enabled) calls.performanceQuery(input);
            return { data: [], isError: false, refetch: () => {} };
          },
        },
        listOnlineEvaluationSummaries: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            const dataUpdatedAt = useSyncExternalStore(subscribe, () => state.summariesReadAt);
            if (options.enabled) calls.summariesQuery(input);
            return {
              dataUpdatedAt,
              data:
                options.enabled &&
                !state.summariesLoading &&
                (!state.summariesError || state.summariesHeld)
                  ? { window: { start: 0, end: 0, timeZone: "UTC" }, evaluations: state.summaries }
                  : undefined,
              isError: options.enabled && state.summariesError,
              refetch: calls.summariesRefetch,
            };
          },
        },
      },
      experiments: { getAllByProjectId: { useQuery: () => ({ data: [] }) } },
      modelProvider: {
        listAllForProjectForFrontend: {
          useQuery: () => ({ data: [{ provider: "openai", enabled: true, customModels: null }] }),
        },
      },
    },
  };
});

const monitor = (overrides: Record<string, unknown> = {}) => ({
  id: "mon_judge",
  name: "Refund within policy",
  checkType: "langevals/llm_boolean",
  level: "trace",
  enabled: true,
  executionMode: "ON_MESSAGE",
  experimentId: null,
  evaluator: null,
  ...overrides,
});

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

const summary = (overrides: Record<string, unknown> = {}) => ({
  monitorId: "mon_judge",
  metric: "pass_rate",
  totals: totals({ runs: 120, passCount: 120, passed: 102, passRate: 0.85, costUsd: 2.94 }),
  days: [],
  runsPerDay: 120 / 7,
  costPerDayUsd: 0.42,
  cappedUntil: null,
  ...overrides,
});

const editorOn = (options: ConstructorParameters<typeof FakeMonitorHost>[0] = {}) =>
  new FakeMonitorHost({
    editorEnabled: true,
    grants: new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]),
    ...options,
  });

const DAY = 24 * 60 * 60 * 1000;

/** The week is read again now, on a page that stays open. */
const readAgain = (summaries: Record<string, unknown>[]) =>
  act(() => {
    state.summaries = summaries;
    state.summariesLoading = false;
    state.summariesReadAt = Date.now();
    for (const listener of state.listeners) listener();
  });

const rowOf = (id: string) => screen.getByTestId(`monitor-row-${id}`);

beforeEach(() => {
  state.monitors = [monitor()];
  state.terms = { kind: "charged", pausedUntil: null };
  state.piiUnavailable = undefined;
  state.evaluatorsLoading = false;
  state.summaries = [summary()];
  state.summariesError = false;
  state.summariesLoading = false;
  state.summariesHeld = false;
  state.toggleError = null;
  state.summariesReadAt = Date.now();
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

describe("given the online evaluations editor is on", () => {
  describe("when the viewer opens the list", () => {
    /** @scenario Each row shows the engine, level, last seven days, runs, cost a day and status */
    it("reads the engine, level, week, runs, cost a day and an on switch", () => {
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText("LLM judge")).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-level-mon_judge")).toHaveTextContent("Trace");
      expect(
        within(row).getByTestId("monitor-level-mon_judge").querySelector("svg"),
      ).not.toBeNull();
      expect(within(row).getByTestId("monitor-result-mon_judge-headline")).toHaveTextContent(
        "85% pass",
      );
      expect(within(row).getByTestId("monitor-result-mon_judge-detail")).toHaveTextContent(
        "18 of 120 failed",
      );
      expect(within(row).getByTestId("monitor-result-mon_judge")).toHaveAttribute(
        "title",
        "85% pass, 18 of 120 failed. 120 judged in the last 7 days.",
      );
      expect(
        within(row).getByRole("figure", { name: "Performance trend for Refund within policy" }),
      ).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-cost-mon_judge")).toHaveTextContent("$0.42");
      expect(
        within(row).getByRole("checkbox", { name: "Pause Refund within policy" }),
      ).toBeChecked();
      expect(screen.getByRole("columnheader", { name: "Last 7 days" })).toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Judged" })).toBeNull();
      expect(calls.summariesQuery).toHaveBeenCalledWith({
        projectId: "proj-1",
        timeZone: "Europe/Amsterdam",
      });
    });

    /** @scenario Each row names who created the evaluation, when, and when it last ran */
    it("names the creator, the creation day and the last run", () => {
      state.monitors = [
        // 23:30 UTC is already 4 Dec in the project's zone (Europe/Amsterdam).
        monitor({ createdBy: { id: "u1", name: "Ana" }, createdAt: "2026-12-03T23:30:00.000Z" }),
      ];
      state.summaries = [summary({ lastRunAt: Date.now() - 2 * 60 * 60 * 1000 })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(screen.getByRole("columnheader", { name: "Last ran" })).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-last-run-mon_judge")).toHaveTextContent(
        "2 hours ago",
      );
      expect(screen.getByRole("columnheader", { name: "Created" })).toBeInTheDocument();
      const created = within(row).getByTestId("monitor-created-mon_judge");
      expect(within(created).getByText("4 Dec 2026")).toBeInTheDocument();
      expect(within(created).getByText("Ana")).toBeInTheDocument();
    });

    /** @scenario An evaluation without a recorded creator still says when it was created */
    it("says when it was created and shows no last run", () => {
      state.monitors = [monitor({ createdBy: null, createdAt: "2026-12-03T12:00:00.000Z" })];
      state.summaries = [summary({ lastRunAt: null })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      const lastRun = within(row).getByTestId("monitor-last-run-mon_judge");
      expect(lastRun).toHaveTextContent("Not this week");
      expect(within(row).getByTestId("monitor-created-mon_judge")).toHaveTextContent(
        /^3 Dec 2026$/,
      );
    });

    /** @scenario "An evaluation whose model shuts down within 30 days says so" */
    it("says under its model that it shuts down soon", () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T10:00:00Z") });
      const settings = { model: "openai/gpt-5.4-nano", prompt: "Is it polite?" };
      const config = { evaluatorType: "langevals/llm_boolean", settings };
      state.monitors = [
        monitor({ evaluator: { id: "evaluator_model", type: "evaluator", config } }),
        monitor({ id: "mon_plain", name: "Plain" }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
      vi.useRealTimers();

      expect(within(rowOf("mon_judge")).getByTestId("monitor-model-notice")).toHaveTextContent(
        "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
      );
      expect(within(rowOf("mon_plain")).queryByTestId("monitor-model-notice")).toBeNull();
    });

    /** @scenario Each row names the model its evaluator calls beside the cost a day */
    it("names the judge model under the engine, and none for a code evaluator", () => {
      state.monitors = [
        monitor({
          id: "mon_model",
          name: "Polite",
          evaluator: {
            id: "evaluator_model",
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: { model: "openai/gpt-6-luna", prompt: "Is it polite?" },
            },
          },
        }),
        monitor({
          id: "mon_code",
          name: "Code check",
          evaluator: { id: "evaluator_code", type: "code", config: { code: "x = 1" } },
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const model = within(rowOf("mon_model")).getByTestId("monitor-model-mon_model");
      expect(model).toHaveTextContent("gpt-6-luna");
      expect(model).not.toHaveTextContent("openai/");
      expect(model.querySelector("svg")).not.toBeNull();
      expect(within(rowOf("mon_code")).queryByTestId("monitor-model-mon_code")).toBeNull();
    });

    /** @scenario A LangWatch model reads by its product name with the LangWatch logo */
    it("names a LangWatch model by its product name, with its logo", () => {
      state.monitors = [
        monitor({
          id: "mon_decision",
          name: "Caller frustration",
          evaluator: {
            id: "evaluator_decision",
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: { model: "langwatch/instant-evals", prompt: "Is the caller frustrated?" },
            },
          },
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const model = within(rowOf("mon_decision")).getByTestId("monitor-model-mon_decision");
      expect(model).toHaveTextContent("LangWatch Instant (preview)");
      expect(model.querySelector("svg")).not.toBeNull();
    });

    /** @scenario A model we no longer offer reads as no longer offered */
    it("names a retired model as no longer offered, without its id, vendor or logo", () => {
      state.monitors = [
        monitor({
          id: "mon_retired",
          name: "Caller frustration",
          evaluator: {
            id: "evaluator_retired",
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: {
                model: "typesafe/decisions:jev-1.14.0",
                prompt: "Is the caller frustrated?",
              },
            },
          },
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const model = within(rowOf("mon_retired")).getByTestId("monitor-model-mon_retired");
      expect(model).toHaveTextContent(/^Model no longer offered$/);
      expect(model).toHaveAttribute("title", "Model no longer offered");
      expect(model.querySelector("svg")).toBeNull();
      expect(rowOf("mon_retired").outerHTML).not.toMatch(/typesafe|jev/i);
    });

    /** @scenario The engine shows as a coloured chip with its icon */
    it("draws each engine as a chip with its icon", () => {
      state.monitors = [
        monitor(),
        monitor({ id: "mon_topics", name: "Topics", checkType: "langwatch/topic_clustering" }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      for (const [id, name] of [
        ["mon_judge", "LLM judge"],
        ["mon_topics", "Topic clustering"],
      ] as const) {
        const chip = within(rowOf(id)).getByTestId("engine-chip");
        expect(chip).toHaveTextContent(name);
        expect(chip.querySelector("svg")).not.toBeNull();
      }
    });

    /** @scenario A topic clustering evaluation reads as its topics */
    it("reads a topic clustering week as its topics, split by share", () => {
      state.monitors = [
        monitor({
          id: "mon_topics",
          name: "Topics",
          checkType: "langwatch/topic_clustering",
          level: "batch",
          evaluator: {
            id: "evaluator_topics",
            type: "evaluator",
            config: { evaluatorType: "langwatch/topic_clustering", settings: {} },
          },
        }),
      ];
      state.summaries = [
        summary({
          monitorId: "mon_topics",
          metric: "label",
          totals: totals({
            runs: 592,
            labels: [
              { label: "Scenario Threads", count: 302, share: 0.51, grouped: false },
              { label: "Conversation Metadata", count: 290, share: 0.49, grouped: false },
            ],
          }),
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_topics");
      expect(within(row).getByTestId("monitor-result-mon_topics-headline")).toHaveTextContent(
        "2 topics",
      );
      expect(within(row).getByTestId("monitor-result-mon_topics-detail")).toHaveTextContent(
        "largest Scenario Threads (51%)",
      );
      expect(within(row).queryByText("Scenario Threads 51%")).toBeNull();
      expect(row.querySelectorAll("[data-label-share]")).toHaveLength(2);
    });

    /** @scenario The list leads to a new evaluation from the templates and to the guardrail drawer */
    it("opens the guardrail drawer and the evaluation templates, with no explanation line", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const host = editorOn();
      renderWithMonitorHost(<OnlineEvaluationsScreen />, host);

      await user.click(screen.getByRole("button", { name: /Set up guardrail/ }));
      expect(host.overlays).toEqual([{ drawer: "guardrails" }]);
      expect(host.navigations).toEqual([]);

      await user.click(screen.getByRole("button", { name: /New online evaluation/ }));
      expect(host.navigations).toEqual([expect.stringMatching(/\/online-evaluations\/templates$/)]);
      expect(host.overlays).toEqual([{ drawer: "guardrails" }]);
      expect(screen.queryByRole("button", { name: /More evaluation types/ })).toBeNull();
      expect(screen.queryByText(/judge your traces as they arrive/)).toBeNull();
    });

    /** @scenario A scored evaluation shows its mean score and a category evaluation its leading label */
    it("reads a mean score and a leading label", () => {
      state.monitors = [
        monitor({ id: "mon_score", name: "Helpfulness", checkType: "langevals/llm_score" }),
        monitor({ id: "mon_topic", name: "Topic", checkType: "langevals/llm_category" }),
      ];
      state.summaries = [
        summary({
          monitorId: "mon_score",
          metric: "score",
          totals: totals({ runs: 40, scoreCount: 40, meanScore: 0.72 }),
        }),
        summary({
          monitorId: "mon_topic",
          metric: "label",
          totals: totals({
            runs: 50,
            labels: [
              { label: "billing", count: 30, share: 0.6, grouped: false },
              { label: "shipping", count: 20, share: 0.4, grouped: false },
            ],
          }),
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(within(rowOf("mon_score")).getByText("Mean score 0.72")).toBeInTheDocument();
      expect(within(rowOf("mon_topic")).getByText("billing 60%")).toBeInTheDocument();
      expect(within(rowOf("mon_topic")).getByText("50 judged")).toBeInTheDocument();
      expect(rowOf("mon_topic").querySelectorAll("[data-label-share]")).toHaveLength(2);
    });

    /** @scenario An evaluation without runs this week waits for traces */
    it("waits for traces and counts no runs", () => {
      state.summaries = [];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText("Waiting for traces")).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-result-mon_judge-detail")).toHaveTextContent(
        "0 judged",
      );
      expect(within(row).queryByRole("figure")).toBeNull();
      expect(within(row).getByTestId("monitor-cost-mon_judge")).toHaveTextContent("None");
    });

    /** @scenario An older evaluation without runs this week says it had no results */
    it("says an older evaluation had no results this week", () => {
      state.monitors = [monitor({ createdAt: new Date(Date.now() - 30 * DAY).toISOString() })];
      state.summaries = [];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(screen.getByTestId("monitor-result-mon_judge-headline")).toHaveTextContent(
        "No results in the last 7 days",
      );
    });

    /** @scenario An evaluation whose traces stopped coming says since when */
    it("says since when an evaluation judged nothing, only while traces should come", () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
      state.summariesReadAt = Date.now();
      const quietAt = Date.now() - 3 * DAY;
      const ids = { mon_quiet: {}, mon_off: { enabled: false }, mon_batch: { level: "batch" } };
      state.monitors = [
        ...Object.entries(ids).map(([id, overrides]) => monitor({ id, ...overrides })),
        monitor({ id: "mon_live" }),
      ];
      state.summaries = [
        ...Object.keys(ids).map((monitorId) => summary({ monitorId, lastRunAt: quietAt })),
        summary({ monitorId: "mon_live", lastRunAt: Date.now() - 2 * 60 * 60 * 1000 }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
      vi.useRealTimers();

      expect(screen.getByTestId("monitor-quiet-mon_quiet")).toHaveTextContent(
        "No results since 21 Dec",
      );
      for (const id of ["mon_off", "mon_batch", "mon_live"]) {
        expect(screen.queryByTestId(`monitor-quiet-${id}`)).toBeNull();
      }
    });

    describe("when the page stays open", () => {
      beforeEach(() => {
        vi.useFakeTimers({ now: new Date("2026-12-24T10:00:00Z") });
        state.summariesReadAt = Date.now();
      });
      afterEach(() => vi.useRealTimers());

      const lastRan = () => screen.getByTestId("monitor-last-run-mon_judge");

      /** @scenario "When it last ran goes by the clock while the page stays open" */
      it("counts a run that ended while the week was still loading as past", () => {
        state.summariesLoading = true;
        renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
        act(() => void vi.advanceTimersByTime(5_000));

        readAgain([summary({ lastRunAt: Date.now() - 2_000 })]);

        expect(lastRan()).toHaveTextContent("2 seconds ago");
      });

      /** @scenario "When it last ran goes by the clock while the page stays open" */
      it("reads now for a run ahead of this clock, and counts on without a new read", () => {
        state.summaries = [summary({ lastRunAt: Date.now() + 2_000 })];
        renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
        expect(lastRan()).toHaveTextContent(/^now$/);

        vi.setSystemTime(Date.now() + 5 * 60_000 + 30_000);
        act(() => void vi.advanceTimersByTime(1_000));

        expect(lastRan()).toHaveTextContent("5 minutes ago");
      });

      /** @scenario A stopped evaluation reads as stopped until tomorrow */
      it("reads as stopped only until its cap ends, without a new read", () => {
        state.summaries = [summary({ cappedUntil: Date.now() + 2 * 60 * 60 * 1000 })];
        renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
        expect(within(rowOf("mon_judge")).getByText(/^Stopped until/)).toBeInTheDocument();

        act(() => void vi.advanceTimersByTime(60 * 60 * 1000 + 1));
        expect(within(rowOf("mon_judge")).getByText(/^Stopped until/)).toBeInTheDocument();
        act(() => void vi.advanceTimersByTime(60 * 60 * 1000));

        expect(within(rowOf("mon_judge")).queryByText(/^Stopped until/)).toBeNull();
      });

      /** @scenario "When it last ran goes by the clock while the page stays open" */
      it("says since when its traces stopped, once a later read brings no run", () => {
        const held = summary({ lastRunAt: Date.now() - 60_000 });
        state.summaries = [held];
        renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
        expect(screen.queryByTestId("monitor-quiet-mon_judge")).toBeNull();

        vi.setSystemTime(Date.now() + 3 * DAY);
        readAgain([held]);

        expect(screen.getByTestId("monitor-quiet-mon_judge")).toHaveTextContent(
          "No results since 24 Dec",
        );
      });
    });

    /** @scenario An evaluation that is not running says so instead of waiting for traces */
    it("says an evaluation is off or paused when it has no results", () => {
      state.monitors = [
        monitor({ id: "mon_off", enabled: false }),
        monitor({ id: "mon_paused", enabled: false, autoPausedReason: "The judge failed" }),
      ];
      state.summaries = [
        summary({ monitorId: "mon_paused", metric: null, totals: totals(), costPerDayUsd: null }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      for (const [id, word] of [
        ["mon_off", "Off"],
        ["mon_paused", "Paused"],
      ] as const) {
        const row = rowOf(id);
        expect(within(row).getByTestId(`monitor-result-${id}-headline`)).toHaveTextContent(word);
        expect(within(row).getByTestId(`monitor-result-${id}-detail`)).toHaveTextContent(
          "no results in the last 7 days",
        );
        expect(within(row).queryByText("Waiting for traces")).toBeNull();
      }
    });

    /** @scenario An evaluation that skipped everything reads the same in the list and on its page */
    it("says everything was skipped, not that it waits for traces", () => {
      state.monitors = [monitor({ level: "thread" })];
      state.summaries = [summary({ metric: null, totals: totals({ skipped: 12 }) })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(within(rowOf("mon_judge")).getByText("All 12 conversations skipped")).toBeVisible();
    });

    /** @scenario A batch over conversations counts conversations in the list too */
    it("names conversations for a batch that judges conversations", () => {
      state.monitors = [
        monitor({ level: "batch", query: "SELECT ConversationId FROM conversations" }),
      ];
      state.summaries = [summary({ metric: null, totals: totals({ skipped: 12 }) })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(within(rowOf("mon_judge")).getByText("All 12 conversations skipped")).toBeVisible();
    });

    /** @scenario A label with a comma stays whole in the list */
    it("keeps a label with a comma on the first line", () => {
      const labels = [{ label: "late, but refunded", count: 79, share: 0.79, grouped: false }];
      state.summaries = [summary({ metric: "label", totals: totals({ runs: 100, labels }) })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByTestId("monitor-result-mon_judge-headline")).toHaveTextContent(
        "late, but refunded 79%",
      );
      expect(within(row).getByTestId("monitor-result-mon_judge-detail")).toHaveTextContent(
        "100 judged",
      );
    });

    /** @scenario "An evaluation that judged nothing because traces arrived too late says so" */
    it("says how many traces arrived too late instead of waiting for traces", () => {
      state.summaries = [summary({ metric: null, totals: totals({}), lateTraces: 120 })];
      const { unmount } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(within(rowOf("mon_judge")).getByTestId("monitor-result-mon_judge")).toHaveTextContent(
        "120 traces in this project arrived more than 3 days after they ran, so they weren't judged on arrival",
      );
      unmount();

      state.summaries = [summary({ metric: null, totals: totals({}), lateTraces: 0 })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
      expect(within(rowOf("mon_judge")).getByText("Waiting for traces")).toBeInTheDocument();
    });

    /** @scenario An evaluation whose runs all errored says so instead of waiting for traces */
    it("says how many traces failed with an error", () => {
      state.summaries = [summary({ metric: null, totals: totals({ errors: 8 }) })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText("8 traces failed with an error")).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-failed-mon_judge")).toHaveTextContent("Not judging");
      expect(within(row).queryByText("Waiting for traces")).toBeNull();
    });

    /** @scenario An evaluation that started failing this week warns beside its pass rate */
    it("warns about failed traces beside a week that otherwise passed", () => {
      state.summaries = [
        summary({
          metric: "pass_rate",
          totals: totals({ runs: 40, passCount: 40, passed: 40, passRate: 1, errors: 8 }),
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText(/100% pass/)).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-failed-mon_judge")).toHaveTextContent(
        "8 traces failed with an error",
      );
    });

    /** @scenario An evaluation whose runs were all skipped says why instead of waiting for traces */
    it("says every conversation was skipped as nothing to judge", () => {
      state.summaries = [
        summary({
          metric: null,
          totals: totals({ skipped: 12 }),
          topSkipReason: "Instant Evals skipped this evaluation: nothing_to_judge",
        }),
      ];
      state.monitors = [monitor({ level: "thread" })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByTestId("monitor-result-mon_judge-headline")).toHaveTextContent(
        "All 12 conversations skipped",
      );
      expect(within(row).getByTestId("monitor-result-mon_judge-detail")).toHaveTextContent(
        "nothing to judge",
      );
      expect(within(row).queryByRole("figure")).toBeNull();
      expect(within(row).queryByText("Waiting for traces")).toBeNull();
    });

    /** @scenario A stopped evaluation reads as stopped until tomorrow */
    it("reads a cap ending at the next midnight as capped until tomorrow", () => {
      const tomorrow = new Date();
      tomorrow.setHours(24, 0, 0, 0);
      state.summaries = [summary({ cappedUntil: tomorrow.getTime() })];
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        editorOn({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      );

      expect(within(rowOf("mon_judge")).getByText("Stopped until tomorrow")).toBeInTheDocument();
    });

    /** @scenario A guardrail never reads as capped */
    it("shows no cap on a guardrail", () => {
      const tomorrow = new Date();
      tomorrow.setHours(24, 0, 0, 0);
      state.monitors = [monitor({ executionMode: "AS_GUARDRAIL" })];
      state.summaries = [summary({ cappedUntil: tomorrow.getTime() })];
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        editorOn({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      );

      expect(within(rowOf("mon_judge")).getByText("Guardrail")).toBeInTheDocument();
      expect(screen.queryByTestId("monitor-capped-mon_judge")).toBeNull();
    });

    /** @scenario A built-in check that follows fixed rules shows Code as its engine */
    it("names a rule-based check's engine Code", () => {
      state.monitors = [monitor({ checkType: "langevals/competitor_blocklist" })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(within(rowOf("mon_judge")).getByText("Code")).toBeInTheDocument();
      expect(within(rowOf("mon_judge")).queryByText("Specialised model")).toBeNull();
    });

    /** @scenario A deterministic evaluation reads as matches, at no cost */
    it("reads a deterministic evaluation's week as matches at no cost", () => {
      state.monitors = [
        monitor({
          checkType: "langwatch/query",
          evaluator: {
            type: "evaluator",
            config: { evaluatorType: "langwatch/query", settings: { column: "matched" } },
            engine: { kind: "query", resultType: "matched", column: "matched", failOnMatch: true },
          },
        }),
      ];
      state.summaries = [
        summary({
          totals: totals({
            runs: 2140,
            passCount: 2140,
            passed: 2098,
            passRate: 0.98,
            costUsd: 0,
            matched: 42,
            labels: [
              { label: "No match", count: 2098, share: 0.98, grouped: false },
              { label: "Matched", count: 42, share: 0.02, grouped: false },
            ],
          }),
          costPerDayUsd: 0,
        }),
      ];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText("Exact checks")).toBeInTheDocument();
      expect(within(row).getByText("42 matched of 2,140")).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-cost-mon_judge")).toHaveTextContent("$0.00");
    });

    /** @scenario A viewer without cost access sees cost as hidden, not as zero */
    it("reads cost as hidden for a viewer without cost access", () => {
      state.summaries = [summary({ costPerDayUsd: null })];
      renderWithMonitorHost(
        <OnlineEvaluationsScreen />,
        editorOn({ grants: new Set(["evaluations:view"]) }),
      );

      const cost = screen.getByTestId("monitor-cost-mon_judge");
      expect(cost).toHaveTextContent("Hidden");
      expect(screen.queryByText("$0.00")).toBeNull();
    });

    /** @scenario Cost that was never recorded reads as not recorded */
    it("reads an unrecorded cost as not recorded", () => {
      state.summaries = [summary({ costPerDayUsd: null })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(screen.getByTestId("monitor-cost-mon_judge")).toHaveTextContent("Not recorded");
    });

    /** @scenario The list shows placeholders while the seven-day results load */
    it("shows placeholders, not zero runs, until the results arrive", () => {
      state.summariesLoading = true;
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByTestId("monitor-result-loading-mon_judge")).toBeInTheDocument();
      expect(within(row).queryByText("Waiting for traces")).toBeNull();
      expect(within(row).queryByTestId("monitor-runs-mon_judge")).toBeNull();
    });

    /** @scenario The list explains a summaries read that failed */
    it("keeps every row and says the results are unavailable", () => {
      state.summariesError = true;
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      expect(within(rowOf("mon_judge")).getByText("Results unavailable")).toBeInTheDocument();
      expect(within(rowOf("mon_judge")).getByText("Refund within policy")).toBeInTheDocument();
      expect(within(rowOf("mon_judge")).getByText("Unavailable")).toBeInTheDocument();
      expect(within(rowOf("mon_judge")).queryByText("Not this week")).toBeNull();
    });

    /** @scenario The list offers a retry when the seven-day results cannot be read */
    it("reads the summaries again on Try again", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.summariesError = true;
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const banner = screen.getByTestId("summaries-error");
      expect(banner).toHaveTextContent("Couldn't load the last 7 days");
      await user.click(within(banner).getByRole("button", { name: "Try again" }));
      expect(calls.summariesRefetch).toHaveBeenCalled();
    });

    /** @scenario A failed refresh keeps the results already shown */
    it("keeps the held results and offers a retry", () => {
      state.summariesError = true;
      state.summariesHeld = true;
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText("85% pass")).toBeInTheDocument();
      expect(within(row).queryByText("Results unavailable")).toBeNull();
      expect(screen.getByTestId("summaries-error")).toHaveTextContent(
        "Couldn't refresh the last 7 days",
      );
    });
  });

  describe("when the viewer turns a status switch off", () => {
    beforeEach(async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
      await user.click(screen.getByRole("checkbox", { name: "Pause Refund within policy" }));
    });

    /** @scenario The status switch pauses and resumes an evaluation */
    it("asks to pause that evaluation", () => {
      expect(calls.toggle).toHaveBeenCalledWith({
        id: "mon_judge",
        projectId: "proj-1",
        enabled: false,
      });
    });

    /** @scenario A status change on the list shows on the details page */
    it("writes the confirmed status into that evaluation's details read and the list", () => {
      expect(calls.written).toHaveBeenCalledWith(
        "getById",
        { projectId: "proj-1", id: "mon_judge" },
        { id: "mon_judge", enabled: false },
      );
      expect(calls.written).toHaveBeenCalledWith("getAllForProject", { projectId: "proj-1" }, [
        { id: "mon_judge", enabled: false },
      ]);
    });
  });

  describe("when the viewer picks Edit in an evaluation's actions", () => {
    /** @scenario Edit in the list opens the evaluation in the editor */
    it("opens the evaluation's editor page, not the drawer", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.monitors = [
        monitor({
          query: "SELECT TraceId FROM traces",
          evaluatorId: "evaluator_1",
          evaluator: { id: "evaluator_1", type: "code", config: { code: "x = 1" } },
          preconditions: [],
        }),
      ];
      const host = editorOn();
      renderWithMonitorHost(<OnlineEvaluationsScreen />, host);

      await user.click(screen.getByRole("button", { name: /Actions for Refund within policy/ }));
      await user.click(await screen.findByText("Edit"));

      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_judge/edit"]);
      expect(host.overlays).toEqual([]);
    });
  });

  describe("when the viewer turns a status switch off and the change fails", () => {
    /** @scenario A failed status change says so and keeps the switch as it was */
    it("reports the failure and leaves the evaluation running", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.toggleError = new Error("internal_error");
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const toggle = screen.getByRole("checkbox", { name: "Pause Refund within policy" });
      await user.click(toggle);

      expect(host.failures).toEqual([
        { error: state.toggleError, fallbackTitle: "Couldn't change the status" },
      ]);
      expect(calls.written).not.toHaveBeenCalled();
      expect(toggle.closest("label")).toHaveAttribute("data-state", "checked");
    });
  });

  describe("when the viewer clicks an evaluation's name or its row", () => {
    /** @scenario A click on an evaluation opens its details page */
    it("opens its details page from the name", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      await user.click(screen.getByRole("link", { name: "Refund within policy" }));

      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_judge"]);
    });

    /** @scenario A click on an evaluation opens its details page */
    it("opens its details page from the model beside its engine", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.monitors = [
        monitor({
          evaluator: {
            id: "evaluator_model",
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: { model: "openai/gpt-6-luna", prompt: "Is it polite?" },
            },
          },
        }),
      ];
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      await user.click(within(rowOf("mon_judge")).getByText("gpt-6-luna"));

      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_judge"]);
    });

    /** @scenario A click on an evaluation opens its details page */
    it("opens its details page from anywhere on the row, but not from its switch", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      await user.click(within(rowOf("mon_judge")).getByText("Trace"));
      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_judge"]);

      await user.click(screen.getByRole("checkbox", { name: "Pause Refund within policy" }));
      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_judge"]);
    });

    /** @scenario A click on an evaluation opens its details page */
    it("stays on the list for a click on its actions menu or an item in it", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      await user.click(screen.getByRole("button", { name: /Actions for Refund within policy/ }));
      await user.click(await screen.findByText("Delete"));

      expect(host.navigations).toEqual([]);
    });
  });
});

describe("given the online evaluations editor is off", () => {
  describe("when the viewer opens the list", () => {
    /** @scenario The list stays as it was while the editor is off */
    it("shows the performance column and never reads the summaries", () => {
      renderWithMonitorHost(<OnlineEvaluationsScreen />, new FakeMonitorHost());

      expect(
        screen.getByRole("columnheader", { name: "Performance, last 7 days" }),
      ).toBeInTheDocument();
      expect(calls.performanceQuery).toHaveBeenCalled();
      expect(calls.summariesQuery).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /Set up guardrail/ })).toBeInTheDocument();
    });
  });
});

describe("given an evaluation that was paused automatically", () => {
  const user = userEvent.setup({ pointerEventsCheck: 0 });

  beforeEach(() => {
    state.monitors = [
      monitor({ enabled: false, autoPausedAt: 1, autoPausedReason: "Too many errors" }),
    ];
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());
  });

  /** @scenario An evaluation paused automatically says so under its switch */
  it("says Paused under its switch, and why on hover", async () => {
    const badge = within(rowOf("mon_judge")).getByTestId("monitor-auto-paused");
    const toggle = screen.getByRole("checkbox", { name: "Resume Refund within policy" });
    expect(badge).toHaveTextContent("Paused");
    expect(badge.parentElement?.contains(toggle) ?? false).toBe(true);

    await user.hover(badge);
    expect(
      await screen.findByText("Paused automatically: Too many errors", undefined, {
        timeout: 2_000,
      }),
    ).toBeInTheDocument();
  });

  /** @scenario Resuming an automatically paused evaluation clears the automatic pause */
  it("writes it as resumed with no automatic pause left", async () => {
    await user.click(screen.getByRole("checkbox", { name: "Resume Refund within policy" }));

    expect(calls.written).toHaveBeenCalledWith(
      "getById",
      { projectId: "proj-1", id: "mon_judge" },
      {
        id: "mon_judge",
        enabled: true,
        autoPausedAt: null,
        autoPausedReason: null,
        autoPausedCause: null,
      },
    );
  });
});

describe("given PII detection in the list", () => {
  const pii = (overrides: Record<string, unknown>) =>
    monitor({ checkType: "presidio/pii_detection", ...overrides });

  /** @scenario "A member who may not accept the price is told to ask an admin" */
  it("offers the price of one that is on, and tells a member to ask an admin", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitors = [pii({ enabled: true })];
    state.terms = {
      kind: "not_accepted",
      monthlyMaximumNanoUsd: 100_000_000_000,
      pausedUntil: null,
    };
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    await user.click(
      within(rowOf("mon_judge")).getByRole("button", { name: /^Confirm the price of/ }),
    );
    const dialog = await screen.findByTestId("pii-price-dialog");

    expect(dialog).toHaveTextContent("Ask an organization admin to accept the price.");
    expect(within(dialog).queryByRole("button", { name: "Confirm price" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Save switched off" })).toBeNull();
    expect(calls.toggle).not.toHaveBeenCalled();
  });

  /** @scenario "The list offers the plan where PII detection needs one" */
  it("offers the plan where it needs one, in the same dialog", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitors = [pii({ enabled: true })];
    state.terms = { kind: "not_accepted", pausedUntil: null };
    state.piiUnavailable = { reason: "Needs a plan.", howToEnable: "Upgrade.", upgrade: true };
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    const row = within(rowOf("mon_judge"));
    expect(row.queryByText("Confirm price")).toBeNull();
    await user.click(row.getByRole("button", { name: /^Upgrade plan/ }));

    const dialog = await screen.findByRole("dialog", {
      name: "Upgrade your plan to use PII detection",
    });
    expect(dialog).not.toHaveTextContent("Needs a plan.");
    expect(dialog).toHaveTextContent("Ask an organization admin about upgrading your plan.");
  });

  /** @scenario "The list offers to contact us where no bill can charge for PII detection" */
  it("says the same as the dialog where we cannot charge for it", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitors = [pii({ enabled: true })];
    state.terms = { kind: "charged", pausedUntil: null };
    const link = { label: "Contact us", href: "mailto:support@langwatch.ai" };
    state.piiUnavailable = { reason: "We cannot charge.", howToEnable: "Contact us.", link };
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    const row = within(rowOf("mon_judge"));
    expect(row.queryByText("Confirm price")).toBeNull();
    await user.click(row.getByRole("button", { name: /^Contact us/ }));

    const dialog = await screen.findByRole("dialog", { name: "Contact us to use PII detection" });
    expect(dialog).toHaveTextContent("We cannot charge.");
    expect(within(dialog).getByRole("link", { name: "Contact us" })).toBeInTheDocument();
  });

  /** @scenario "The list offers the plan where PII detection needs one" */
  it("offers the plan also after the price was accepted, and only to one that is on", () => {
    state.monitors = [pii({ enabled: true }), pii({ id: "mon_off", name: "Off", enabled: false })];
    state.terms = { kind: "charged", pausedUntil: null };
    state.piiUnavailable = { reason: "Needs a plan.", howToEnable: "Upgrade.", upgrade: true };
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    const plan = { name: /^Upgrade plan/ };
    expect(within(rowOf("mon_judge")).getByRole("button", plan)).toBeInTheDocument();
    expect(within(rowOf("mon_off")).queryByRole("button", plan)).toBeNull();
  });

  /** @scenario "The list offers the plan where PII detection needs one" */
  it("offers neither the plan nor the price until it knows which", () => {
    state.monitors = [pii({ enabled: true })];
    state.terms = { kind: "not_accepted", pausedUntil: null };
    state.evaluatorsLoading = true;
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    expect(screen.queryByTestId("pii-confirm-price")).toBeNull();
  });

  /** @scenario "PII detection that is on and checks nothing says so in its status" */
  it("says of a new one without a payer that it is not checking, beside its switch", async () => {
    const older = { id: "mon_older", name: "Older", ranPiiBeforePrice: true };
    state.monitors = [pii({ ranPiiBeforePrice: false }), pii(older)];
    state.terms = { kind: "not_accepted", pausedUntil: null };
    state.piiUnavailable = { reason: "Needs a plan.", howToEnable: "Upgrade.", upgrade: true };
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    const row = within(rowOf("mon_judge"));
    expect(row.getByText("Not checking")).toBeInTheDocument();
    expect(within(rowOf("mon_older")).queryByText("Not checking")).toBeNull();
    await userEvent
      .setup({ pointerEventsCheck: 0 })
      .click(row.getByRole("checkbox", { name: "Pause Refund within policy" }));
    expect(calls.toggle).toHaveBeenCalledWith({
      id: "mon_judge",
      projectId: "proj-1",
      enabled: false,
    });
  });

  /** @scenario "PII checks paused at the monthly maximum say until when" */
  it("says in its row that the monthly maximum is reached", () => {
    state.monitors = [pii({ enabled: true })];
    state.terms = { kind: "charged", pausedUntil: Date.UTC(2027, 0, 1) };
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    expect(within(rowOf("mon_judge")).getByText("Monthly maximum reached")).toBeInTheDocument();
  });

  /** @scenario "PII detection that is on with no accepted price offers the price again" */
  it("offers nothing once the price is accepted", () => {
    state.monitors = [pii({ enabled: true })];
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    expect(screen.queryByRole("button", { name: /^Confirm the price of/ })).toBeNull();
  });

  /** @scenario "A PII guardrail that is off says what that means" */
  it("says on the switch that a guardrail that is off checks nothing", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitors = [pii({ enabled: false, executionMode: "AS_GUARDRAIL" })];
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    await user.hover(screen.getByRole("checkbox", { name: "Resume Refund within policy" }));

    expect(
      await screen.findByText(
        "Off. This guardrail checks nothing and lets everything through.",
        undefined,
        { timeout: 2_000 },
      ),
    ).toBeInTheDocument();
  });
});

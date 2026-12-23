/**
 * @vitest-environment jsdom
 *
 * Tests the online evaluations list while the editor is on: each row's last seven days, runs,
 * cost a day, cap and status, and the way to its Results tab.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */

import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationsScreen from "../online-evaluations.screen.tsx";

const { state, calls } = vi.hoisted(() => ({
  state: {
    monitors: [] as Record<string, unknown>[],
    summaries: [] as Record<string, unknown>[],
    summariesError: false,
    summariesLoading: false,
    summariesHeld: false,
    toggleError: null as unknown,
  },
  calls: {
    summariesQuery: vi.fn(),
    summariesRefetch: vi.fn(),
    performanceQuery: vi.fn(),
    toggle: vi.fn(),
    written: vi.fn(),
  },
}));

type Written = { setData: (input: unknown, update: (held: unknown) => unknown) => void };
/** The cache writes the list's status switch makes, and nothing more. */
type ListUtils = { monitors: { getAllForProject: Written; getById: Written } };

/** Records what a cache write leaves behind, applied to what the cache held. */
const writtenTo = ({ name, held }: { name: string; held: unknown }): Written => ({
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
                getById: writtenTo({ name: "getById", held: { id: "mon_judge", enabled: true } }),
              },
              "utils.monitors",
            ),
          },
          "utils",
        ),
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
        toggle: mutation(calls.toggle, () => state.toggleError),
        delete: mutation(vi.fn()),
        copy: mutation(vi.fn()),
      },
      evaluations: {
        getMonitorPerformanceForProject: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            if (options.enabled) calls.performanceQuery(input);
            return { data: [], isError: false, refetch: () => {} };
          },
        },
        listOnlineEvaluationSummaries: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            if (options.enabled) calls.summariesQuery(input);
            return {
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

const rowOf = (id: string) => screen.getByTestId(`monitor-row-${id}`);

beforeEach(() => {
  state.monitors = [monitor()];
  state.summaries = [summary()];
  state.summariesError = false;
  state.summariesLoading = false;
  state.summariesHeld = false;
  state.toggleError = null;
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
      expect(within(row).getByText("Trace")).toBeInTheDocument();
      expect(within(row).getByText("85% pass, 18 of 120 failed")).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-runs-mon_judge")).toHaveTextContent("120");
      expect(within(row).getByTestId("monitor-cost-mon_judge")).toHaveTextContent("$0.42");
      expect(
        within(row).getByRole("checkbox", { name: "Pause Refund within policy" }),
      ).toBeChecked();
      expect(screen.getByRole("columnheader", { name: "Last 7 days" })).toBeInTheDocument();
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
      expect(within(row).getByTestId("monitor-created-mon_judge")).toHaveTextContent(
        "Created by Ana on 4 Dec 2026",
      );
      expect(within(row).getByTestId("monitor-last-run-mon_judge")).toHaveTextContent(
        "Last ran 2 hours ago",
      );
    });

    /** @scenario An evaluation without a recorded creator still says when it was created */
    it("says when it was created and shows no last run", () => {
      state.monitors = [monitor({ createdBy: null, createdAt: "2026-12-03T12:00:00.000Z" })];
      state.summaries = [summary({ lastRunAt: null })];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByTestId("monitor-created-mon_judge")).toHaveTextContent(
        "Created 3 Dec 2026",
      );
      expect(within(row).queryByTestId("monitor-last-run-mon_judge")).toBeNull();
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

      expect(within(rowOf("mon_model")).getByTestId("monitor-model-mon_model")).toHaveTextContent(
        "openai/gpt-6-luna",
      );
      expect(within(rowOf("mon_code")).queryByTestId("monitor-model-mon_code")).toBeNull();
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
    });

    /** @scenario An evaluation without runs this week waits for traces */
    it("waits for traces and counts no runs", () => {
      state.summaries = [];
      renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      const row = rowOf("mon_judge");
      expect(within(row).getByText("Waiting for traces")).toBeInTheDocument();
      expect(within(row).getByTestId("monitor-runs-mon_judge")).toHaveTextContent("0");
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
      expect(within(row).queryByText("Waiting for traces")).toBeNull();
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
      expect(
        within(row).getByText("All 12 conversations skipped: nothing to judge"),
      ).toBeInTheDocument();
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
      state.monitors = [monitor({ checkType: "langevals/exact_match" })];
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
      expect(within(row).getByText("Deterministic")).toBeInTheDocument();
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
      expect(within(row).getByText("85% pass, 18 of 120 failed")).toBeInTheDocument();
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

  describe("when the viewer clicks an evaluation's name", () => {
    /** @scenario A click on an evaluation opens its details page */
    it("opens its details page", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const { host } = renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

      await user.click(screen.getByRole("link", { name: "Refund within policy" }));

      expect(host.navigations).toEqual(["/web-app/online-evaluations/mon_judge"]);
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
    });
  });
});

describe("given an evaluation that was paused automatically", () => {
  /** @scenario Resuming an automatically paused evaluation clears the automatic pause */
  it("writes it as resumed with no automatic pause left", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    state.monitors = [
      monitor({ enabled: false, autoPausedAt: 1, autoPausedReason: "Too many errors" }),
    ];
    renderWithMonitorHost(<OnlineEvaluationsScreen />, editorOn());

    await user.click(screen.getByRole("checkbox", { name: "Resume Refund within policy" }));

    expect(calls.written).toHaveBeenCalledWith(
      "getById",
      { projectId: "proj-1", id: "mon_judge" },
      { id: "mon_judge", enabled: true, autoPausedAt: null, autoPausedReason: null },
    );
  });
});

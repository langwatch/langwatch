/**
 * @vitest-environment jsdom
 * Topic clustering in the editor: offered only at batch level, saved as the topic clustering
 * evaluator with no model, refused away from batch level, and read back on an edit.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";

type DescribeInput = { level: "trace" | "thread" | "conversation" | "batch"; query: string };

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  saved: undefined as unknown,
}));

/** Describe as the server answers, with the statement's selections read loosely. */
function describeStatement({ level }: DescribeInput) {
  return {
    valid: true as const,
    matchPlan: deriveMonitorMatchPlan({
      level: level === "thread" ? "conversation" : level,
      conditions: [],
      selections: [
        { text: "TraceId", alias: null, appFunction: null },
        { text: "input", alias: null, appFunction: null },
        { text: "output", alias: null, appFunction: null },
      ],
      endRule: null,
      endConditions: [],
    }),
    deterministicIssues: [],
  };
}

vi.mock("../../../behavior/monitor-api.ts", () => {
  const invalidate = { invalidate: () => Promise.resolve() };
  const mutation = (procedure: string, answer: (input: Record<string, unknown>) => unknown) => ({
    useMutation: () => ({
      mutateAsync: async (input: Record<string, unknown>) => {
        store.writes.push({ procedure, input });
        return answer(input);
      },
    }),
  });
  const answered = (data: unknown) => ({
    data,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: () => Promise.resolve(),
  });
  return {
    monitorApi: createApiFixture<MonitorApiMap & { useUtils: unknown }>(
      {
        useUtils: (() => ({
          monitors: { getAllForProject: invalidate, getById: invalidate },
          evaluators: { listVersions: invalidate, getCreationAllowance: invalidate },
        })) as never,
        monitors: createApiFixture(
          {
            getAllForProject: { useQuery: () => answered([]) },
            getPiiCheckTerms: { useQuery: () => ({ data: undefined, isError: false }) },
            rewriteQuery: { useMutation: () => ({ isPending: false, isError: false }) },
            describeQuery: {
              useQuery: (input: DescribeInput, options: { enabled: boolean }) =>
                answered(options.enabled ? describeStatement(input) : undefined),
            },
            getById: { useQuery: () => answered(store.saved) },
            create: mutation("monitors.create", () => ({ id: "monitor_new" })),
            update: mutation("monitors.update", (input) => ({ id: input.id })),
          } as never,
          "monitorApi.monitors",
        ),
        evaluators: createApiFixture(
          {
            create: mutation("evaluators.create", () => ({ id: "evaluator_1" })),
            checkUpdate: mutation("evaluators.checkUpdate", () => undefined),
            update: mutation("evaluators.update", () => ({ id: "evaluator_1", version: 2 })),
            assignLabel: mutation("evaluators.assignLabel", () => ({})),
            getCreationAllowance: { useQuery: () => answered(undefined) },
            listVersions: {
              useQuery: () => answered({ versions: [], labels: [], availableLabels: [] }),
            },
          } as never,
          "monitorApi.evaluators",
        ),
        evaluationReviews: createApiFixture(
          { getCorrections: { useQuery: () => answered(undefined) } } as never,
          "monitorApi.evaluationReviews",
        ),
        evaluations: createApiFixture(
          {
            availableEvaluators: { useQuery: () => answered(undefined) },
            listOnlineEvaluationSummaries: { useQuery: () => answered(undefined) },
            estimateOnlineEvaluationCost: { useQuery: () => answered(undefined) },
            testOnlineEvaluation: mutation("evaluations.testOnlineEvaluation", () => ({})),
            previewOnlineEvaluationTest: { useQuery: () => answered(undefined) },
          } as never,
          "monitorApi.evaluations",
        ),
        modelProvider: {
          listDecisionModelsForProject: { useQuery: () => answered([]) },
          getResolvedDefault: { useQuery: () => answered(null) },
          listAllForProjectForFrontend: {
            useQuery: () => answered([{ provider: "openai", enabled: true }]),
          },
        } as never,
        instantEval: { access: { useQuery: () => answered({ hostedReleased: true }) } } as never,
        traces: { getFieldNames: { useQuery: () => answered(undefined) } } as never,
      },
      "monitorApi",
    ),
  };
});

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

const SAVED_STATEMENT = [
  "SELECT TraceId,",
  "  ConversationId,",
  "  conversation(ConversationId) AS conversation",
  "FROM conversations",
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}",
  "  AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}",
].join("\n");

function savedTopicsMonitor() {
  return {
    id: "monitor_1",
    name: "Weekly topics",
    checkType: "langwatch/topic_clustering",
    query: SAVED_STATEMENT,
    endRule: null,
    schedule: { cron: "0 0 * * 1", timezone: "Europe/Amsterdam" },
    level: "batch",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_saved",
    evaluator: {
      id: "evaluator_saved",
      projectId: "proj-1",
      name: "Weekly topics",
      type: "evaluator",
      config: { evaluatorType: "langwatch/topic_clustering", settings: {} },
      engine: { kind: "specialised", evaluatorType: "langwatch/topic_clustering" },
      workflowId: null,
    },
    preconditions: [],
    mappings: { mapping: {}, expansions: [] },
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
  };
}

beforeEach(() => {
  store.writes = [];
  store.saved = undefined;
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

function renderNew(query?: Readonly<Record<string, string>>) {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true, ...(query ? { query } : {}) }),
  );
}

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function pickLevel(label: "Batch" | "Trace") {
  await user().click(screen.getByText("Variables", { selector: "span" }));
  await user().click(within(screen.getByTestId("level-picker")).getByText(label));
}

function wrote(procedure: string) {
  return store.writes.filter((write) => write.procedure === procedure).map((write) => write.input);
}

describe("given the address names the topic clustering template", () => {
  /** @scenario "The topic clustering template opens ready to save" */
  it("saves a daily batch topic clustering evaluation without another choice", async () => {
    renderNew({ template: "topic-clustering" });
    await pause();

    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Topics");
    expect(screen.getByTestId("engine-topics")).toHaveAttribute("aria-pressed", "true");
    await user().click(screen.getByTestId("save-evaluation"));
    await pause();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { evaluatorType: "langwatch/topic_clustering", settings: {} },
    });
    const saved = wrote("monitors.create")[0];
    expect(saved).toMatchObject({ name: "Topics", level: "batch" });
    expect(saved?.query).toContain("CapturedInput AS input");
    expect(saved?.schedule).toMatchObject({ cron: expect.stringMatching(/^\d+ \d+ \* \* \*$/) });
  });
});

describe("given a new online evaluation", () => {
  describe("when it runs at batch level", () => {
    /** @scenario "Topic clustering is offered at batch level" */
    it("offers Topic clustering and asks for no model", async () => {
      renderNew();
      await pickLevel("Batch");

      const tile = screen.getByTestId("engine-topics");
      expect(tile).toBeEnabled();
      expect(tile).toHaveTextContent("Topic clustering");
      await user().click(tile);

      expect(tile).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByTestId("judge-body")).toBeNull();
      expect(screen.queryByText("Model", { selector: "label" })).toBeNull();
      expect(screen.queryByText("Topic clustering runs only at batch level.")).toBeNull();
    });

    /** @scenario "Saving a topic clustering evaluation writes the topic clustering evaluator" */
    it("saves the langwatch/topic_clustering evaluator with no model, at batch level", async () => {
      renderNew();
      await pickLevel("Batch");
      await pause();
      fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Topics" } });
      await user().click(screen.getByTestId("engine-topics"));
      await user().click(screen.getByTestId("save-evaluation"));
      await pause();

      await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
      const evaluator = wrote("evaluators.create")[0];
      expect(evaluator).toMatchObject({
        type: "evaluator",
        config: { evaluatorType: "langwatch/topic_clustering", settings: {} },
      });
      expect(JSON.stringify(evaluator)).not.toContain("model");
      await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
      expect(wrote("monitors.create")[0]).toMatchObject({
        level: "batch",
        schedule: expect.objectContaining({ cron: expect.any(String) }),
      });
    });
  });

  describe("when it runs on each trace", () => {
    /** @scenario "Topic clustering is not offered at trace or conversation level" */
    it("dims Topic clustering and says on hover it runs only at batch level", async () => {
      renderNew();

      expect(screen.getByTestId("engine-topics")).toBeDisabled();
      await user().hover(screen.getByTestId("engine-hint-topics"));
      expect(
        await screen.findByText("Topic clustering runs only at batch level."),
      ).toBeInTheDocument();
    });
  });

  describe("when Topic clustering was picked and the evaluation moves to trace level", () => {
    /** @scenario "Leaving batch level with Topic clustering picked stops the save" */
    it("saves nothing and says Topic clustering runs only at batch level", async () => {
      renderNew();
      await pickLevel("Batch");
      await user().click(screen.getByTestId("engine-topics"));
      await pickLevel("Trace");
      await pause();
      fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Topics" } });
      await user().click(screen.getByTestId("save-evaluation"));
      await pause();

      expect(wrote("evaluators.create")).toEqual([]);
      expect(wrote("monitors.create")).toEqual([]);
      expect(screen.getByTestId("topics-error")).toHaveTextContent(
        "Topic clustering runs only at batch level. Pick Batch in What to evaluate.",
      );
    });
  });
});

describe("given a saved topic clustering evaluation", () => {
  /** @scenario "A saved topic clustering evaluation opens with Topic clustering picked" */
  it("opens with Topic clustering picked and How to judge editable", async () => {
    store.saved = savedTopicsMonitor();
    renderWithMonitorHost(
      <EditOnlineEvaluationScreen />,
      new FakeMonitorHost({
        params: { monitorId: "monitor_1" },
        grants: GRANTS,
        editorEnabled: true,
      }),
    );
    await pause();

    expect(screen.getByTestId("engine-topics")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("saved-evaluator-body")).toBeNull();
  });

  /** @scenario "A topic clustering evaluation the move created shows its time and saves it unchanged" */
  it("shows Daily at 14:37 with an hour to change, and saves 37 14 * * * back", async () => {
    const schedule = { cron: "37 14 * * *", timezone: "UTC" };
    store.saved = { ...savedTopicsMonitor(), schedule };
    renderWithMonitorHost(
      <EditOnlineEvaluationScreen />,
      new FakeMonitorHost({
        params: { monitorId: "monitor_1" },
        grants: GRANTS,
        editorEnabled: true,
      }),
    );
    await pause();
    await user().click(screen.getByText("Variables", { selector: "span" }));

    const daily = within(screen.getByTestId("batch-period")).getByText("Daily").closest("label");
    expect(daily).toHaveAttribute("data-state", "checked");
    expect(screen.getByTestId("batch-hour")).toHaveDisplayValue("14:37");

    await user().click(screen.getByTestId("save-evaluation"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ level: "batch" });
    expect(wrote("monitors.update")[0]?.schedule).toEqual(schedule);
  });
});

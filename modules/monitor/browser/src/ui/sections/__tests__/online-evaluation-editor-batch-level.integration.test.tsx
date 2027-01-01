/**
 * @vitest-environment jsdom
 * The batch level in the editor: settings, the bounded statement, Save, Test it and an edit, over
 * a describe that refuses a batch statement without its period as the server does.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { newBatchMinuteOf } from "@langwatch/monitor-contract/draft";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type * as Time from "@langwatch/time";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";

/** The schedule's clock reads the faked Date too, whatever Temporal the runtime has. */
vi.mock("@langwatch/time", async (importOriginal) => {
  const actual = await importOriginal<typeof Time>();
  return {
    ...actual,
    nowInstant: () => actual.Temporal.Instant.fromEpochMilliseconds(Date.now()),
  };
});

type PlanInput = Parameters<typeof deriveMonitorMatchPlan>[0];
type DescribeInput = { level: "trace" | "thread" | "conversation" | "batch"; query: string };

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  saved: undefined as unknown,
  estimate: undefined as unknown,
}));

/** The selections between SELECT and FROM, split on the commas outside parentheses. */
function selectionsOf(select: string): PlanInput["selections"] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of select.replace(/^\s*SELECT\s+/i, "")) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      items.push(current.trim());
      current = "";
    } else current += char;
  }
  items.push(current.trim());
  return items.map((text) => ({
    text,
    alias: /\s+AS\s+(\w+)$/i.exec(text)?.[1] ?? null,
    appFunction: null,
  }));
}

/** The ids the server needs as columns of their own; it refuses a statement without one. */
function missingIdIssues({ select, columns }: { select: string; columns: readonly string[] }) {
  const selected = selectionsOf(select).map(({ text, alias }) => alias ?? text);
  return columns
    .filter((column) => !selected.includes(column))
    .map((column) => ({
      field: "query" as const,
      code: column === "TraceId" ? "query_trace_id_missing" : "query_conversation_id_missing",
      message: `Select ${column} as its own column: each batch finds its items by it.`,
    }));
}

/** Describe as the server answers: a batch statement must read both period parameters. */
function describeStatement({ level, query }: DescribeInput) {
  const isPeriodRead =
    query.includes("{dashboard_context_period_start:DateTime64(3)}") &&
    query.includes("{dashboard_context_period_end:DateTime64(3)}");
  if (level === "batch" && !isPeriodRead) {
    return {
      valid: false as const,
      issues: [
        {
          field: "query" as const,
          code: "batch_query_needs_period",
          message: "Bound the batch by its window.",
        },
      ],
    };
  }
  const [select = "", rest = ""] = query.split(/\sFROM\s+/i);
  const isOverConversations = /^conversations\b/.test(rest);
  const needsIds = level !== "trace";
  const issues = needsIds
    ? missingIdIssues({
        select,
        columns: ["TraceId", ...(isOverConversations ? ["ConversationId"] : [])],
      })
    : [];
  if (issues.length > 0) return { valid: false as const, issues };
  const where = /\sWHERE\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim();
  const conditions = (where ? where.split(/\s+AND\s+/i) : []).map((text) => ({
    text,
    expression: { kind: "column" as const, name: text },
  }));
  return {
    valid: true as const,
    matchPlan: deriveMonitorMatchPlan({
      level: level === "thread" ? "conversation" : level,
      conditions,
      selections: selectionsOf(select),
      endRule: null,
      endConditions: [],
    }),
    deterministicIssues: [],
  };
}

const TEST_RESULT = {
  window: { from: "2026-12-18T22:00:00Z", to: "2026-12-18T23:00:00Z" },
  traces: [],
  hasMore: false,
  totalCostUsd: 0,
  hasLateCosts: false,
};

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
              useQuery: (input: DescribeInput, options: { enabled: boolean }) => {
                if (options.enabled) store.writes.push({ procedure: "describe", input });
                return answered(options.enabled ? describeStatement(input) : undefined);
              },
            },
            getById: { useQuery: () => answered(store.saved) },
            create: mutation("monitors.create", () => ({ id: "monitor_new" })),
            update: mutation("monitors.update", (input) => ({ id: input.id })),
          } as never,
          "monitorApi.monitors",
        ),
        user: {
          getDismissedTours: {
            useQuery: () => ({ data: { tours: ["online_evaluation_editor"] } }),
          },
          dismissTour: { useMutation: () => ({}) },
        } as never,
        evaluators: createApiFixture(
          {
            create: mutation("evaluators.create", () => ({ id: "evaluator_1" })),
            checkUpdate: mutation("evaluators.checkUpdate", () => undefined),
            update: mutation("evaluators.update", () => ({ id: "evaluator_1", version: 2 })),
            assignLabel: mutation("evaluators.assignLabel", () => ({})),
            getAll: { useQuery: () => ({ ...answered([]), refetch: () => undefined }) },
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
            estimateOnlineEvaluationCost: {
              useQuery: (_input: unknown, options: { enabled: boolean }) =>
                answered(options.enabled ? store.estimate : undefined),
            },
            testEvaluator: { useMutation: () => ({}) },
            generateOnlineEvaluationSampleRows: { useMutation: () => ({}) },
            testOnlineEvaluation: mutation("evaluations.testOnlineEvaluation", () => TEST_RESULT),
            previewOnlineEvaluationTest: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (options.enabled) store.writes.push({ procedure: "preview", input });
                return answered(undefined);
              },
            },
          } as never,
          "monitorApi.evaluations",
        ),
        plan: { getActivePlan: { useQuery: () => answered({ type: "FREE" }) } } as never,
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
const VIEWER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The minute this project's new batches start at. */
const MINUTE = newBatchMinuteOf("proj-1");

/** The hour and weekday a new batch starts at: the ones it is now. */
function nowSlot() {
  const now = new Date();
  return { hour: now.getHours(), weekday: now.getDay() };
}

const TRACE_PERIOD =
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}\n  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";

const CONVERSATION_BATCH_STATEMENT = [
  "SELECT TraceId,",
  "  ConversationId,",
  "  conversation(ConversationId) AS conversation",
  "FROM conversations",
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}",
  "  AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}",
].join("\n");

const SAVED_SCHEDULE = { cron: "0 0 * * 1", timezone: "Europe/Amsterdam" };

function savedMonitor(overrides: Record<string, unknown> = {}) {
  return {
    id: "monitor_1",
    name: "Weekly resolved",
    checkType: "langevals/llm_boolean",
    query: CONVERSATION_BATCH_STATEMENT,
    endRule: null,
    schedule: SAVED_SCHEDULE,
    level: "batch",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_saved",
    evaluator: {
      id: "evaluator_saved",
      projectId: "proj-1",
      name: "Resolved",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5", prompt: "Was {{conversation}} resolved?" },
      },
      engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
      workflowId: null,
    },
    preconditions: [],
    mappings: { mapping: {}, expansions: [] },
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    ...overrides,
  };
}

/** One clock for the schedule a new batch starts at and the slot these tests expect. */
const FROZEN_NOW = Date.parse("2026-12-22T15:20:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROZEN_NOW);
  store.writes = [];
  store.estimate = undefined;
  store.saved = undefined;
});

afterEach(() => {
  vi.useRealTimers();
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

function renderNew() {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
}

function renderEdit() {
  return renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants: GRANTS,
      editorEnabled: true,
    }),
  );
}

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function openTab(name: string) {
  await user().click(screen.getByText(name, { selector: "span" }));
}

/** Picks a segment by its label inside the control with this test id. */
async function pick(testId: string, label: string) {
  await user().click(within(screen.getByTestId(testId)).getByText(label));
}

function segment(testId: string, label: string) {
  return within(screen.getByTestId(testId)).getByText(label).closest("label");
}

async function pickBatch() {
  await openTab("Variables");
  await pick("level-picker", "Batch");
}

function statement() {
  return (screen.getByTestId("query-statement") as HTMLTextAreaElement).value;
}

function wrote(procedure: string) {
  return store.writes.filter((write) => write.procedure === procedure).map((write) => write.input);
}

/** A counted estimate whose matches come to `perDay` a day. */
function estimateMatching(perDay: number) {
  const daily = { perDay, isAtLeast: false };
  return {
    valid: true,
    window: { days: 7, start: "2026-12-11T00:00:00Z", end: "2026-12-18T00:00:00Z" },
    traces: daily,
    matched: daily,
    matchedUnit: "trace",
    calls: daily,
    costPerCallUsd: null,
    costPerDayUsd: null,
    pricing: { basis: "unpriced", tokensPerCall: null, sizedFrom: null },
    countedAt: "2026-12-18T00:00:00Z",
    isCached: false,
  };
}

describe("given a new online evaluation", () => {
  /** @scenario "The level settings offer Batch" */
  it("offers Trace, Conversation and Batch in the level token, with no Soon label", async () => {
    renderNew();
    await user().click(screen.getByTestId("plain-level"));
    const settings = await screen.findByTestId("level-settings");
    for (const label of ["Trace", "Conversation", "Batch"]) {
      expect(within(settings).getByText(label).closest("label")).not.toHaveAttribute(
        "data-disabled",
      );
    }
    expect(settings).not.toHaveTextContent(/soon/i);
  });

  /** @scenario "Picking Batch shows the period and the item settings" */
  it("shows Hourly, Daily and Weekly with Daily picked at this hour, and the item", async () => {
    renderNew();
    await user().click(screen.getByTestId("plain-level"));
    const settings = await screen.findByTestId("level-settings");
    await user().click(within(settings).getByText("Batch"));
    expect(within(settings).getByTestId("batch-controls")).toBeInTheDocument();
    expect(segment("batch-period", "Daily")).toHaveAttribute("data-state", "checked");
    expect(segment("batch-period", "Hourly")).toHaveAttribute("data-state", "unchecked");
    expect(segment("batch-period", "Weekly")).toHaveAttribute("data-state", "unchecked");
    expect(segment("batch-item", "Trace")).toHaveAttribute("data-state", "checked");
    expect(segment("batch-item", "Conversation")).toBeInTheDocument();
    const hour = screen.getByTestId<HTMLSelectElement>("batch-hour");
    expect(hour).toHaveValue(String(nowSlot().hour));
    expect(hour.selectedOptions[0]?.textContent).toMatch(
      new RegExp(`:${String(MINUTE).padStart(2, "0")}$`),
    );
    expect(screen.queryByTestId("batch-hint")).toBeNull();
    await user().click(within(settings).getByText("Hourly"));
    expect(screen.getByTestId("batch-hint")).toHaveTextContent("Every hour");
  });

  /** @scenario "Traces cannot be picked where a run reads its whole window" */
  it("turns picking traces for Test it off, with the press that allows it", async () => {
    renderNew();
    expect(screen.getByTestId("pick-traces")).toBeEnabled();
    await pickBatch();
    expect(screen.getByTestId("pick-traces")).toBeDisabled();
    const off = within(screen.getByTestId("pick-traces-off")).getByRole("group");
    expect(off).toHaveAccessibleName(/A batch reads its whole window at once/);
    await user().hover(off);
    await user().click(await screen.findByRole("button", { name: "Switch to traces" }));
    await waitFor(() => expect(screen.getByTestId("pick-traces")).toBeEnabled());
  });

  /** @scenario "Picking Batch over traces bounds the statement by the window" */
  it("reads FROM traces bounded by the period, and says it in plain words", async () => {
    renderNew();
    await pickBatch();
    await openTab("Query");
    expect(statement()).toContain("FROM traces");
    expect(statement()).toContain(
      `${TRACE_PERIOD}\n  AND ${applicationTrafficConditionOf("trace")}`,
    );
    await pause();
    await openTab("Simple");
    expect(screen.getByTestId("plain-words-sentence")).toHaveTextContent(
      /^Every day's traces from your live application, not tests or simulations, the judge reads the input and the output\./,
    );
    expect(screen.queryByText("Bound the batch by its window.")).toBeNull();
  });

  /** @scenario "Picking Conversation as the batch item reads the conversations view" */
  it("reads FROM conversations bounded on LastTraceAt, and Trace brings its statement back", async () => {
    renderNew();
    await pickBatch();
    await openTab("Query");
    const traceStatement = statement();
    await openTab("Variables");
    await pick("batch-item", "Conversation");
    await openTab("Query");
    expect(statement()).toBe(
      `${CONVERSATION_BATCH_STATEMENT}\n  AND ${applicationTrafficConditionOf("conversation")}`,
    );

    await openTab("Variables");
    await pick("batch-item", "Trace");
    await openTab("Query");
    expect(statement()).toBe(traceStatement);
  });

  /** @scenario "Simple opens once the batch item is the one the typed query reads" */
  it("opens Simple when the item picked is the one the query reads", async () => {
    renderNew();
    await pickBatch();
    await openTab("Query");
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: { value: CONVERSATION_BATCH_STATEMENT },
    });
    await pause();
    expect(screen.getByRole("radio", { name: "Simple" })).toBeDisabled();

    await openTab("Variables");
    await pick("batch-item", "Conversation");
    expect(screen.getByRole("radio", { name: "Simple" })).toBeEnabled();
    await openTab("Query");
    expect(statement()).toBe(CONVERSATION_BATCH_STATEMENT);
  });

  /** @scenario "Saving a batch-level evaluation sends the level, the statement and the schedule" */
  it("writes level batch, the bounded statement and the weekly cron in the viewer's zone", async () => {
    renderNew();
    await pickBatch();
    await pick("batch-period", "Weekly");
    const slot = nowSlot();
    expect(screen.getByTestId("batch-weekday")).toHaveValue(String(slot.weekday));
    const weeklyCron = `${MINUTE} ${slot.hour} * * ${slot.weekday}`;
    await pause();
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Weekly" } });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(screen.getByTestId("save-evaluation"));
    await pause();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    const written = wrote("monitors.create")[0];
    expect(written).toMatchObject({
      level: "batch",
      schedule: { cron: weeklyCron, timezone: VIEWER_ZONE },
      endRule: null,
      sample: 1,
    });
    expect(written?.query).toContain(TRACE_PERIOD);
    expect(wrote("describe").at(-1)).toMatchObject({
      level: "batch",
      schedule: { cron: weeklyCron, timezone: VIEWER_ZONE },
    });
  });

  /** @scenario "A weekly batch of conversations saves from plain words alone" */
  it("saves a weekly conversation batch picked in the level popover, never refused", async () => {
    renderNew();
    const isRefused = () => screen.queryByText(/Bound the batch by its window/) !== null;
    await user().click(screen.getByTestId("plain-level"));
    await screen.findByTestId("level-settings");
    for (const [control, label] of [
      ["level-picker", "Batch"],
      ["batch-period", "Weekly"],
      ["batch-item", "Conversation"],
    ] as const) {
      await pick(control, label);
      await pause();
      expect(isRefused()).toBe(false);
    }
    fireEvent.keyDown(screen.getByTestId("level-settings"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("level-settings")).toBeNull());

    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Weekly" } });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await pause();
    await user().click(screen.getByTestId("save-evaluation"));

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    const { hour, weekday } = nowSlot();
    expect(wrote("monitors.create")[0]).toMatchObject({
      level: "batch",
      query: `${CONVERSATION_BATCH_STATEMENT}\n  AND ${applicationTrafficConditionOf("conversation")}`,
      schedule: { cron: `${MINUTE} ${hour} * * ${weekday}`, timezone: VIEWER_ZONE },
    });
    expect(isRefused()).toBe(false);
  });

  /** @scenario "The batch settings offer the day, the hour and the window" */
  it("offers the weekday, the hour and the window, and a picked hour reaches the save", async () => {
    renderNew();
    await pickBatch();
    await pick("batch-period", "Weekly");
    const slot = nowSlot();
    expect(screen.getByTestId("batch-weekday")).toHaveValue(String(slot.weekday));
    expect(screen.getByTestId("batch-hour")).toHaveValue(String(slot.hour));
    expect(screen.getByTestId("batch-window")).toHaveValue("7");
    const hour = slot.hour === 9 ? 10 : 9;
    fireEvent.change(screen.getByTestId("batch-hour"), { target: { value: String(hour) } });
    fireEvent.change(screen.getByTestId("batch-window"), { target: { value: "14" } });
    expect(screen.getByTestId("batch-hour")).toHaveValue(String(hour));
    expect(screen.getByTestId("batch-window")).toHaveValue("14");
    await pause();
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Weekly" } });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(screen.getByTestId("save-evaluation"));
    await pause();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({
      schedule: {
        cron: `${MINUTE} ${hour} * * ${slot.weekday}`,
        timezone: VIEWER_ZONE,
        windowDays: 14,
      },
    });
  });

  /** @scenario "Overlapping windows say an item can be judged more than once" */
  it("warns that a daily batch over 7 days judges a trace up to 7 times", async () => {
    renderNew();
    await pickBatch();
    await pick("batch-period", "Daily");
    expect(screen.queryByTestId("batch-overlap-note")).toBeNull();
    fireEvent.change(screen.getByTestId("batch-window"), { target: { value: "7" } });
    expect(screen.getByTestId("batch-overlap-note")).toHaveTextContent(
      "Each batch reads the 7 days before and a new one runs every day, so a trace can be judged up to 7 times and cost up to 7 times the estimate.",
    );
  });

  /** @scenario "A batch query typed without its window is never refused for it" */
  it("saves a typed conversations query bounded by LastTraceAt instead of refusing it", async () => {
    renderNew();
    await pickBatch();
    await openTab("Query");
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: {
        value:
          "SELECT TraceId,\n  ConversationId,\n  conversation(ConversationId) AS input,\n  conversation(ConversationId) AS output\nFROM conversations",
      },
    });
    await pause();
    expect(screen.queryByText("Bound the batch by its window.")).toBeNull();
    expect(screen.queryByText("This query cannot be saved")).toBeNull();
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Typed" } });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(screen.getByTestId("save-evaluation"));
    await pause();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    const query = String(wrote("monitors.create")[0]?.query);
    expect(query).toContain("LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}");
    expect(query).toContain("LastTraceAt < {dashboard_context_period_end:DateTime64(3)}");
  });

  /** @scenario "A batch query typed without its window is never refused for it" */
  it("saves a typed traces query bounded by OccurredAt instead of refusing it", async () => {
    renderNew();
    await pickBatch();
    await openTab("Query");
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: {
        value: "SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces",
      },
    });
    await pause();
    expect(screen.queryByText("Bound the batch by its window.")).toBeNull();
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Typed" } });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(screen.getByTestId("save-evaluation"));
    await pause();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]?.query).toContain(TRACE_PERIOD);
  });

  /** @scenario "At batch level the sample control is hidden" */
  it("hides the sample", async () => {
    renderNew();
    expect(screen.getByLabelText("Share of matches judged, slider")).toBeInTheDocument();
    await pickBatch();
    expect(screen.queryByLabelText("Share of matches judged, slider")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Runs on" })).toBeNull();
    expect(screen.getByTestId("batch-runs-on")).toHaveTextContent(
      "Every match in the batch, up to 10,000 traces.",
    );
  });

  /** @scenario "The editor shows the batch limit before saving" */
  it("says the batch limit under Runs on when the estimate matches more than 10,000 a day", async () => {
    store.estimate = estimateMatching(14_300);
    renderNew();
    await pickBatch();
    expect(await screen.findByTestId("batch-limit-note", {}, { timeout: 3_000 })).toHaveTextContent(
      "About 14,300 traces match each day. Each batch judges the first 10,000 and leaves the rest.",
    );
  });

  /** @scenario "Test it at batch level sends the schedule" */
  it("previews and tests the bounded statement with the hourly schedule", async () => {
    renderNew();
    await pause();
    await pickBatch();
    await pick("batch-period", "Hourly");
    await pause();
    const hourly = { cron: `${MINUTE} * * * *`, timezone: VIEWER_ZONE };
    expect(wrote("preview").at(-1)).toMatchObject({
      level: "batch",
      schedule: hourly,
      query: expect.stringContaining(TRACE_PERIOD),
    });

    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("evaluations.testOnlineEvaluation")).toHaveLength(1));
    expect(wrote("evaluations.testOnlineEvaluation")[0]).toMatchObject({
      draft: { level: "batch", schedule: hourly, query: expect.stringContaining(TRACE_PERIOD) },
    });
    expect(wrote("evaluations.testOnlineEvaluation")[0]).not.toHaveProperty("window");
    expect(screen.getByTestId("test-range")).toHaveTextContent("Latest batch");
    expect(await screen.findByTestId("test-plan")).toHaveTextContent(
      /\d{2}:\d{2} to .*\d{2}:\d{2}/,
    );
    expect(screen.getByTestId("test-empty")).toHaveTextContent(
      "No trace in this window matches the query.",
    );
  });

  /** @scenario "A batch-level draft can be tested on a picked range instead of its latest batch" */
  it("sends the picked range, and none again for the latest batch", async () => {
    renderNew();
    await pause();
    await pickBatch();
    await pause();
    await user().click(screen.getByTestId("test-range"));
    await user().click(await screen.findByText("Last 7 days"));
    await waitFor(() =>
      expect(wrote("preview").at(-1)).toMatchObject({ level: "batch", window: { days: 7 } }),
    );

    await user().click(screen.getByTestId("test-range"));
    await user().click(await screen.findByRole("button", { name: "Latest batch" }));
    await waitFor(() => expect(wrote("preview").at(-1)).not.toHaveProperty("window"));
  });
});

describe("given a saved batch-level evaluation", () => {
  beforeEach(async () => {
    store.saved = savedMonitor();
    renderEdit();
    await pause();
    await openTab("Variables");
  });

  /** @scenario "A saved batch-level evaluation opens with its period and item" */
  it("shows Batch, Weekly and Conversation, and saves the same schedule back", async () => {
    expect(segment("level-picker", "Batch")).toHaveAttribute("data-state", "checked");
    expect(segment("batch-period", "Weekly")).toHaveAttribute("data-state", "checked");
    expect(segment("batch-item", "Conversation")).toHaveAttribute("data-state", "checked");
    expect(screen.queryByTestId("batch-hint")?.textContent ?? null).toBe(
      VIEWER_ZONE === "Europe/Amsterdam"
        ? null
        : "Every Monday at 00:00 (Europe/Amsterdam), over the week before.",
    );

    await user().click(screen.getByTestId("save-evaluation"));
    await pause();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      level: "batch",
      query: CONVERSATION_BATCH_STATEMENT,
      schedule: SAVED_SCHEDULE,
      endRule: null,
    });
  });

  /** @scenario "Switching a saved conversation batch to Trace lists traces with the trace statement" */
  it("previews the trace statement at trace level, with no schedule, and lists without failing", async () => {
    store.writes = [];
    await pick("level-picker", "Trace");
    await pause();

    const previews = wrote("preview");
    expect(previews.length).toBeGreaterThan(0);
    for (const preview of previews) {
      expect(preview).toMatchObject({
        level: "trace",
        query: expect.stringContaining("FROM traces"),
      });
      expect(preview).not.toHaveProperty("schedule");
      expect(String(preview.query)).not.toContain("dashboard_context_period");
    }
    expect(screen.queryByTestId("test-preview-failed")).toBeNull();
  });
});

describe("given a saved query the words cannot say", () => {
  /** @scenario "A query the words cannot show in full stays as written when its level changes" */
  it("keeps every part of the query through each level, and saves it", async () => {
    const select = "SELECT TraceId, CapturedOutput AS output\nFROM traces -- all traffic";
    const prompt = "Is {{output}} polite?";
    const order = "ORDER BY StartTime DESC";
    const query = `${select}\n${order}`;
    const { evaluator, ...saved } = savedMonitor();
    const settings = { model: "openai/gpt-5", prompt };
    const config = { ...evaluator.config, settings };
    store.saved = {
      ...saved,
      evaluator: { ...evaluator, config },
      level: "trace",
      schedule: null,
      query,
    };
    renderEdit();
    await pause();
    for (const level of ["Conversation", "Batch"]) {
      await openTab("Variables");
      await pick("level-picker", level);
      await openTab("Query");
      expect(statement()).toBe(query);
      await pause();
      expect(wrote("describe").at(-1)).toMatchObject({ level: level.toLowerCase() });
    }

    await user().click(screen.getByTestId("save-evaluation"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("evaluators.update")).toEqual([]);
    const update = wrote("monitors.update")[0];
    expect(update).toMatchObject({ level: "batch" });
    expect(String(update?.query)).toContain(select);
    expect(String(update?.query)).toContain("dashboard_context_period_start");
    expect(String(update?.query).endsWith(order)).toBe(true);
  });

  /** @scenario "The batch's question follows the view its query reads" */
  it("moves the question with the query's own FROM, not with the item picked", async () => {
    const { evaluator } = savedMonitor();
    const settings = { model: "openai/gpt-5", prompt: "Is {{output}} polite?" };
    store.saved = savedMonitor({
      query: "SELECT TraceId, CapturedOutput AS output FROM traces -- all traffic",
      evaluator: { ...evaluator, config: { ...evaluator.config, settings } },
    });
    renderEdit();
    await pause();
    const question = () => screen.getByTestId("judge-prompt");
    const write = async (value: string) => {
      await openTab("Query");
      fireEvent.change(screen.getByTestId("query-statement"), { target: { value } });
      await pause();
    };
    await write(
      "SELECT TraceId, ConversationId, conversation(ConversationId) AS conversation FROM conversations -- all",
    );
    expect(question()).toHaveValue("Is {{conversation}} polite?");

    await openTab("Variables");
    await pick("batch-item", "Conversation");
    await pause();
    expect(question()).toHaveValue("Is {{conversation}} polite?");

    await write("SELECT TraceId, CapturedOutput AS output FROM traces -- live traffic");
    expect(question()).toHaveValue("Is {{output}} polite?");
  });

  /** @scenario "Kept conditions on a batch-level evaluation say they do not apply" */
  it("shows the kept condition and says it does not apply at Batch level", async () => {
    store.saved = savedMonitor({
      preconditions: [{ field: "input", rule: "contains", value: "refund" }],
    });
    renderEdit();
    await pause();

    const block = within(screen.getByTestId("only-when"));
    expect(block.getByLabelText("Condition 1 value")).toHaveValue("refund");
    expect(screen.getByTestId("only-when-note")).toHaveTextContent(
      "so they do not apply at Batch level.",
    );
  });
});

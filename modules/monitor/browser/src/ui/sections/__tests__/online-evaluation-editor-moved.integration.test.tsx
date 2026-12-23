/**
 * @vitest-environment jsdom
 *
 * An evaluation the upgrade moved onto a query that selects no variable, opened in the editor:
 * what it says the judge reads, what Test it sends, and what an unchanged save writes back.
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import {
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";

const NOTHING = "Nothing reaches the judge yet. Add a variable in What to evaluate.";
const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
const WINDOW = { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" };
const LISTED = { traceId: TRACE_ID, variables: { input: "How much is the stay?" } };

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  saved: undefined as unknown,
}));

function planOf({ level, query }: { level: string; query: string }) {
  const [select = "", rest = ""] = query.split(/\sFROM\s+/i);
  const where = /\sWHERE\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim();
  return deriveMonitorMatchPlan({
    level: level === "trace" ? "trace" : "conversation",
    conditions: where ? [{ text: where, expression: { kind: "column", name: where } }] : [],
    selections: select
      .replace(/^\s*SELECT\s+/i, "")
      .split(",")
      .map((text) => ({
        text: text.trim(),
        alias: /\s+AS\s+(\w+)$/i.exec(text.trim())?.[1] ?? null,
        appFunction: null,
      })),
    endRule: null,
    endConditions: [],
  });
}

vi.mock("../../../behavior/monitor-api.ts", () => {
  const invalidate = { invalidate: () => Promise.resolve() };
  const mutation = (procedure: string, answer: (input: Record<string, unknown>) => unknown) => ({
    useMutation: () => ({
      isPending: false,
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
  const verdict = () => ({
    ...LISTED,
    status: "processed",
    passed: true,
    score: null,
    label: null,
    details: null,
    costUsd: 0,
  });
  return {
    monitorApi: createApiFixture<MonitorApiMap & { useUtils: unknown }>(
      {
        useUtils: (() => ({
          monitors: { getAllForProject: invalidate, getById: invalidate },
          evaluators: { listVersions: invalidate },
        })) as never,
        monitors: createApiFixture(
          {
            getAllForProject: { useQuery: () => answered([]) },
            describeQuery: {
              useQuery: (input: { level: string; query: string }, options: { enabled: boolean }) =>
                answered(
                  options.enabled
                    ? { valid: true, matchPlan: planOf(input), deterministicIssues: [] }
                    : undefined,
                ),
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
            update: mutation("evaluators.update", () => ({ id: "evaluator_1", version: 2 })),
            assignLabel: mutation("evaluators.assignLabel", () => ({})),
            listVersions: {
              useQuery: () => answered({ versions: [], labels: [], availableLabels: [] }),
            },
          } as never,
          "monitorApi.evaluators",
        ),
        evaluations: createApiFixture(
          {
            availableEvaluators: { useQuery: () => answered({ "presidio/pii_detection": {} }) },
            listOnlineEvaluationSummaries: { useQuery: () => answered(undefined) },
            estimateOnlineEvaluationCost: { useQuery: () => answered(undefined) },
            testOnlineEvaluation: mutation("test", () => ({
              window: WINDOW,
              traces: [verdict()],
              hasMore: false,
              totalCostUsd: 0,
              hasLateCosts: false,
            })),
            previewOnlineEvaluationTest: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (options.enabled) store.writes.push({ procedure: "preview", input });
                return answered(
                  options.enabled
                    ? { window: WINDOW, traces: [LISTED], hasMore: false }
                    : undefined,
                );
              },
            },
          } as never,
          "monitorApi.evaluations",
        ),
        dataPrivacy: createApiFixture(
          {
            getPiiRedactionLevel: { useQuery: () => answered({ level: "ESSENTIAL" }) },
            turnOnPiiRedaction: mutation("dataPrivacy.turnOn", () => ({})),
          } as never,
          "monitorApi.dataPrivacy",
        ),
        modelProvider: {
          listDecisionModelsForProject: { useQuery: () => answered([]) },
        } as never,
        instantEval: { access: { useQuery: () => answered({ hostedReleased: true }) } } as never,
      },
      "monitorApi",
    ),
  };
});

function judgeOf(checkType: string, settings: Record<string, unknown>) {
  return { type: "evaluator", config: { evaluatorType: checkType, settings } };
}

const PROMPT = { model: "openai/gpt-5", prompt: "Was the guest told the price?" };
const CODE = {
  type: "code",
  config: {
    code: "class Code:\n    def __call__(self, input: str = None, output: str = None):\n        return {}",
    inputs: ["input", "output"].map((identifier) => ({ identifier, type: "str" })),
  },
};

const KINDS = [
  {
    kind: "a yes/no judge",
    checkType: "langevals/llm_boolean",
    evaluator: judgeOf("langevals/llm_boolean", PROMPT),
    readsWhole: true,
  },
  {
    kind: "a score judge",
    checkType: "langevals/llm_score",
    evaluator: judgeOf("langevals/llm_score", { ...PROMPT, min: 1, max: 5 }),
    readsWhole: true,
  },
  {
    kind: "a category judge",
    checkType: "langevals/llm_category",
    evaluator: judgeOf("langevals/llm_category", {
      ...PROMPT,
      categories: [
        { name: "told", description: "" },
        { name: "missed", description: "" },
      ],
    }),
    readsWhole: true,
  },
  {
    kind: "PII detection",
    checkType: "presidio/pii_detection",
    evaluator: judgeOf("presidio/pii_detection", { entities: { email_address: true } }),
    readsWhole: false,
  },
  {
    kind: "a code evaluator",
    checkType: "code/evaluator_saved",
    evaluator: CODE,
    readsWhole: false,
  },
  {
    kind: "a workflow evaluator",
    checkType: "custom/evaluator_saved",
    evaluator: { type: "workflow", config: {}, workflowId: "workflow_1" },
    readsWhole: false,
  },
];

const CASES = KINDS.flatMap((kind) => [
  {
    ...kind,
    level: "trace",
    stored: "stored",
    mappings: {
      mapping: { input: { source: "input" }, output: { source: "output" } },
      expansions: [],
    },
    reads: "input from the trace's input, output from the trace's output",
  },
  {
    ...kind,
    level: "trace",
    stored: "no",
    mappings: null,
    reads: kind.readsWhole ? "input from the whole trace" : "input from the trace's input",
  },
  {
    ...kind,
    level: "thread",
    stored: "stored",
    mappings: {
      mapping: { input: { type: "thread", source: "formatted_traces" } },
      expansions: [],
    },
    reads: "input from the whole conversation",
  },
  {
    ...kind,
    level: "thread",
    stored: "no",
    mappings: null,
    reads: kind.readsWhole ? "input from the whole conversation" : "input from the conversation's",
  },
]);
type Case = (typeof CASES)[number];

const KEPT = [{ field: "metadata.labels", rule: "contains", value: "vip" }];
const END_RULE = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 };

/** The evaluation as the move leaves it, or with the query a member saved since. */
function saved(
  {
    checkType,
    level,
    evaluator,
    mappings,
  }: Pick<Case, "checkType" | "level" | "evaluator"> & {
    mappings: unknown;
  },
  overrides: Record<string, unknown> = {},
) {
  const query =
    (overrides.query as string | undefined) ??
    (level === "thread" ? MONITOR_MOVED_CONVERSATION_QUERY : MONITOR_MOVED_QUERY);
  return {
    id: "monitor_1",
    name: "Price told",
    checkType,
    query,
    matchPlan: planOf({ level, query }),
    endRule: level === "thread" ? END_RULE : null,
    level,
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_saved",
    evaluator: { id: "evaluator_saved", name: "Price told", workflowId: null, ...evaluator },
    preconditions: [],
    mappings,
    parameters: {},
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    ...overrides,
  };
}

const JUDGE = CASES[0]!;
const CODE_CASE = CASES.find((one) => one.checkType.startsWith("code/"))!;
const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

beforeEach(() => {
  store.writes = [];
  store.saved = undefined;
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function open(monitor: unknown) {
  store.saved = monitor;
  renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants: GRANTS,
      editorEnabled: true,
    }),
  );
  await pause();
}

async function writeQuery(query: string) {
  await user().click(screen.getByText("Query", { selector: "span" }));
  fireEvent.change(screen.getByTestId("query-statement"), { target: { value: query } });
  await pause();
}

function wrote(procedure: string) {
  return store.writes.filter((write) => write.procedure === procedure).map((write) => write.input);
}

async function save() {
  await user().click(screen.getByTestId("save-evaluation"));
  await pause();
}

describe.each(CASES)("given $kind moved at $level level with $stored mappings", (moved) => {
  const level = moved.level === "thread" ? "conversation" : "trace";

  /** @scenario "How to judge names what a moved evaluation reads" */
  /** @scenario "Test it lists and judges what a moved evaluation reads" */
  it("names what the judge reads, and lists it", async () => {
    await open(saved(moved));

    expect(screen.getByTestId("own-inputs")).toHaveTextContent(moved.reads);
    expect(screen.getByTestId("own-inputs")).toHaveTextContent(
      "A variable added in What to evaluate replaces all of it.",
    );
    expect(screen.queryByText(NOTHING, { exact: false })).toBeNull();
    expect(wrote("preview").at(-1)).toMatchObject({
      level,
      mapped: { evaluatorType: moved.checkType, mappings: moved.mappings },
    });
    expect(screen.getByTestId(`test-row-${TRACE_ID}`)).toHaveTextContent("How much is the stay?");
  });

  /** @scenario "Saving a moved evaluation unchanged writes back what the judge reads" */
  it("saves unchanged with the same query, mappings and conditions, and no version", async () => {
    const monitor = saved(moved, { preconditions: KEPT });
    await open(monitor);
    await save();

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      checkType: moved.checkType,
      level,
      query: monitor.query,
      mappings: moved.mappings,
      preconditions: KEPT,
      endRule: monitor.endRule,
    });
    expect(wrote("evaluators.update")).toEqual([]);
  });
});

describe.each(CASES.filter((one) => !one.checkType.startsWith("custom/")))(
  "given $kind the editor can write, moved at $level level with $stored mappings",
  (moved) => {
    const level = moved.level === "thread" ? "conversation" : "trace";

    /** @scenario "Test it lists and judges what a moved evaluation reads" */
    it("judges the evaluation's own mappings", async () => {
      await open(saved(moved));
      await user().click(screen.getByTestId("run-test"));
      await waitFor(() => expect(wrote("test")).toHaveLength(1));
      expect(wrote("test")[0]).toMatchObject({
        draft: { level, evaluatorType: moved.checkType, mappings: moved.mappings },
      });
      expect(await screen.findByTestId("test-verdict")).toHaveTextContent("pass");
    });
  },
);

describe("given a moved workflow evaluator", () => {
  /** @scenario "Test it lists and judges what a moved evaluation reads" */
  it("lists what it reads and says the editor cannot judge with it", async () => {
    await open(saved(CASES.find((one) => one.checkType.startsWith("custom/"))!));

    expect(screen.getByTestId("test-blocked")).toHaveTextContent(
      "Test it runs on judges this editor can read.",
    );
  });
});

describe("given a moved evaluation whose query a member edits", () => {
  /** @scenario "A variable added to a moved evaluation replaces its mappings" */
  it("names the query's variable alone and tests it without the mappings", async () => {
    await open(saved(JUDGE));
    await writeQuery("SELECT TraceId,\n  Output AS answer\nFROM traces");

    expect(screen.queryByTestId("own-inputs")).toBeNull();
    expect(screen.getByTestId("how-to-judge")).toHaveTextContent("Put {{answer}} in the prompt");
    expect(wrote("preview").at(-1)).not.toHaveProperty("mapped");
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("test")).toHaveLength(1));
    expect(wrote("test")[0]?.draft).not.toHaveProperty("mappings");
  });

  /** @scenario "A saved query without variables reads the mappings whoever wrote it" */
  it("names the default fields for a query a member filtered", async () => {
    const query = "SELECT TraceId\nFROM traces\nWHERE Origin = 'application'";
    await open(saved({ ...JUDGE, mappings: null }, { query }));

    expect(screen.getByTestId("own-inputs")).toHaveTextContent("input from the whole trace");
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ query, mappings: null });
  });
});

describe("given an evaluation that reads nothing", () => {
  async function expectBlocked() {
    expect(screen.queryByTestId("own-inputs")).toBeNull();
    expect(screen.getByTestId("how-to-judge")).toHaveTextContent(NOTHING);
    expect(wrote("preview").at(-1)).not.toHaveProperty("mapped");
    expect(screen.getByTestId("run-test")).toBeDisabled();
    await save();
    expect(wrote("monitors.create")).toEqual([]);
    expect(wrote("monitors.update")).toEqual([]);
    expect(wrote("evaluators.create")).toEqual([]);
  }

  /** @scenario "An evaluation that reads nothing still says so" */
  it("says so for a new evaluation whose query selects no variable", async () => {
    renderWithMonitorHost(
      <NewOnlineEvaluationScreen />,
      new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
    );
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Price told" } });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await writeQuery(MONITOR_MOVED_QUERY);

    await expectBlocked();
  });

  /** @scenario "An evaluation that reads nothing still says so" */
  it("says so when the draft removed every variable the stored query selects", async () => {
    const evaluator = judgeOf("langevals/llm_boolean", {
      ...PROMPT,
      prompt: "Does {{answer}} name the price?",
    });
    const query = "SELECT TraceId,\n  Output AS answer\nFROM traces";
    await open(saved({ ...JUDGE, evaluator }, { query }));
    expect(screen.getByTestId("how-to-judge")).not.toHaveTextContent(NOTHING);
    await writeQuery(MONITOR_MOVED_QUERY);

    await expectBlocked();
  });

  /** @scenario "An evaluation that reads nothing still says so" */
  it("says so for a code evaluator with an empty mapping", async () => {
    await open(saved({ ...CODE_CASE, mappings: { mapping: {}, expansions: [] } }));

    await expectBlocked();
  });
});

describe("given a moved evaluation with a kept condition", () => {
  /** @scenario "Test it says when it does not apply the kept conditions" */
  it("says Test it leaves the conditions out, only while there is one", async () => {
    await open(saved(JUDGE, { preconditions: KEPT }));
    expect(screen.getByTestId("test-kept-conditions")).toHaveTextContent(
      "Test it does not apply the conditions under Only when",
    );
  });

  /** @scenario "Test it says when it does not apply the kept conditions" */
  it("says nothing of conditions when none was kept", async () => {
    await open(saved(JUDGE));
    expect(screen.queryByTestId("test-kept-conditions")).toBeNull();
  });
});

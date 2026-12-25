/**
 * @vitest-environment jsdom
 *
 * An evaluation the upgrade moved onto a query that selects no variable, opened in the editor:
 * what it says the judge reads, what Test it sends, and what an unchanged save writes back.
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import { MONITOR_MOVED_QUERY } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import {
  CASES,
  CODE_CASE,
  JUDGE,
  judgeOf,
  KEPT,
  LISTED,
  planOf,
  PROMPT,
  saved,
  TRACE_ID,
  verdict,
  WINDOW,
} from "./online-evaluation-editor-moved.fixture.ts";

const NOTHING = "Nothing reaches the judge yet. Add a variable in What to evaluate.";

const BACKTESTED = {
  rows: [],
  rowCount: 0,
  agreement: { matched: 0, compared: 0 },
  totalCostUsd: 0,
  hasLateCosts: false,
};

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  saved: undefined as unknown,
}));

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: createApiFixture(
    {
      dataset: createApiFixture(
        {
          getAll: {
            useQuery: () => ({
              data: [
                {
                  id: "dataset_1",
                  name: "Guest questions",
                  columnTypes: [{ name: "question" }, { name: "expected" }],
                },
              ],
              isLoading: false,
              isError: false,
              refetch: () => Promise.resolve(),
            }),
          },
        } as never,
        "datasetClient.dataset",
      ),
    } as never,
    "datasetClient",
  ),
}));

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
  return {
    monitorApi: createApiFixture<MonitorApiMap & { useUtils: unknown }>(
      {
        useUtils: (() => ({
          monitors: { getAllForProject: invalidate, getById: invalidate },
          evaluators: { listVersions: invalidate, getCreationAllowance: invalidate },
          evaluations: {
            previewOnlineEvaluationTest: {
              fetch: (input: Record<string, unknown>) => {
                store.writes.push({ procedure: "backtestList", input });
                return Promise.resolve({ traces: [LISTED], hasMore: false, cutToDays: null });
              },
            },
          },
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
            getCreationAllowance: { useQuery: () => answered(undefined) },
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
            estimateOnlineEvaluationCost: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (options.enabled) store.writes.push({ procedure: "estimate", input });
                return answered(undefined);
              },
            },
            testOnlineEvaluation: mutation("test", () => ({
              window: WINDOW,
              traces: [verdict()],
              hasMore: false,
              totalCostUsd: 0,
              hasLateCosts: false,
            })),
            backtestOnlineEvaluation: mutation("backtest", () => BACKTESTED),
            backtestOnlineEvaluationOnTraces: mutation("backtestOnTraces", () => ({
              ...BACKTESTED,
              window: WINDOW,
              hasMore: false,
            })),
            previewOnlineEvaluationTest: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (String(input.query).includes("media_refs")) return answered(undefined);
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
    expect(screen.getByTestId(`test-trace-${TRACE_ID}`)).toHaveTextContent(TRACE_ID);
  });

  /** @scenario "Test it lists and judges what a moved evaluation reads" */
  it("lists with the judge's model and token limit, and none of its other settings", async () => {
    await open(saved(moved));

    const { mapped } = wrote("preview").at(-1) as { mapped: { settings: unknown } };
    expect(mapped.settings).toEqual(
      moved.checkType.startsWith("langevals/") ? { model: "openai/gpt-5", max_tokens: 4000 } : {},
    );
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
      await user().click(screen.getByTestId(`test-row-${TRACE_ID}`));
      expect(screen.getByTestId(`test-detail-${TRACE_ID}`)).toHaveTextContent(
        "How much is the stay?",
      );
    });
  },
);

describe("given Backtest on a moved evaluation", () => {
  const judge = {
    ...JUDGE,
    mappings: null,
    evaluator: judgeOf("langevals/llm_boolean", {
      ...PROMPT,
      prompt: "Does {{input}} name the price?",
    }),
  };
  const pii = CASES.find((one) => one.checkType === "presidio/pii_detection" && !one.mappings)!;

  async function openBacktest(moved: typeof judge | typeof pii) {
    await open(saved(moved));
    await user().click(screen.getByTestId("backtest-tab"));
  }

  /** @scenario "Backtest reads a moved evaluation's own inputs" */
  it.each([
    { kind: "an LLM judge", moved: judge },
    { kind: "PII detection", moved: pii },
  ])("sends $kind's own mappings on past traces", async ({ moved }) => {
    await openBacktest(moved);
    await user().click(await screen.findByTestId("run-backtest"));

    await waitFor(() => expect(wrote("backtestOnTraces")).toHaveLength(1));
    expect(wrote("backtestOnTraces")[0]).toMatchObject({
      draft: { evaluatorType: moved.checkType, mappings: moved.mappings },
    });
  });

  /** @scenario "Backtest reads a moved evaluation's own inputs" */
  it.each([
    { kind: "an LLM judge", moved: judge, waiting: "Point {{input}} at a column." },
    { kind: "PII detection", moved: pii, waiting: "Point at least one variable at a column." },
  ])("runs $kind on a dataset with its input alone", async ({ moved, waiting }) => {
    await openBacktest(moved);
    await user().click(await screen.findByText("Dataset"));
    await user().selectOptions(await screen.findByTestId("backtest-dataset"), "dataset_1");

    expect(screen.getByTestId("backtest-column-output")).toHaveDisplayValue("None, leave it out");
    expect(screen.getByTestId("backtest-waiting")).toHaveTextContent(waiting);
    await user().selectOptions(screen.getByTestId("backtest-column-input"), "question");
    await user().click(screen.getByTestId("run-backtest"));

    await waitFor(() => expect(wrote("backtest")).toHaveLength(1));
    expect(wrote("backtest")[0]).toMatchObject({
      draft: { evaluatorType: moved.checkType },
      datasetId: "dataset_1",
      columns: { input: "question" },
    });
    expect(wrote("backtest")[0]?.columns).toEqual({ input: "question" });
  });
});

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
    expect(screen.queryByTestId("nothing-read")).toBeNull();
    await user().click(screen.getByText("Variables", { selector: "span" }));
    expect(screen.getByTestId("variable-note-answer")).toHaveTextContent("Not in the prompt");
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

describe("given a moved code evaluator whose mappings hold a field it does not declare", () => {
  /** @scenario "How to judge names what a moved evaluation reads" */
  it("names only the inputs the code declares, and still sends the stored mappings", async () => {
    const mappings = {
      mapping: { input: { source: "input" }, contexts: { source: "contexts" } },
      expansions: [],
    };
    await open(saved({ ...CODE_CASE, mappings }));

    expect(screen.getByTestId("own-inputs")).toHaveTextContent("input from the trace's input");
    expect(screen.getByTestId("own-inputs")).not.toHaveTextContent("contexts");
    expect(wrote("preview").at(-1)).toMatchObject({ mapped: { mappings } });
  });
});

describe("given a moved evaluation with a kept condition", () => {
  /** @scenario "Test it and the estimate apply the kept conditions" */
  it("sends the condition with the list, the test, the backtest and the estimate", async () => {
    await open(saved(JUDGE, { preconditions: KEPT }));
    expect(wrote("preview").at(-1)).toMatchObject({ preconditions: KEPT });
    expect(wrote("estimate").at(-1)).toMatchObject({ preconditions: KEPT });

    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("test")).toHaveLength(1));
    expect(wrote("test")[0]).toMatchObject({ draft: { preconditions: KEPT } });

    await user().click(screen.getByTestId("backtest-tab"));
    await user().click(await screen.findByTestId("run-backtest"));
    await waitFor(() => expect(wrote("backtestOnTraces")).toHaveLength(1));
    expect(wrote("backtestOnTraces")[0]).toMatchObject({ draft: { preconditions: KEPT } });
    expect(wrote("backtestList").at(-1)).toMatchObject({ preconditions: KEPT });
  });

  /** @scenario "Test it and the estimate apply the kept conditions" */
  it("sends an edited value, and nothing while it is empty", async () => {
    await open(saved(JUDGE, { preconditions: KEPT }));
    const value = within(screen.getByTestId("only-when")).getByLabelText("Condition 1 value");
    fireEvent.change(value, { target: { value: "gold" } });
    await pause();
    const edited = [{ ...KEPT[0], value: "gold" }];
    expect(wrote("preview").at(-1)).toMatchObject({ preconditions: edited });
    await waitFor(() => expect(wrote("estimate").at(-1)).toMatchObject({ preconditions: edited }), {
      timeout: 3000,
    });

    fireEvent.change(value, { target: { value: "" } });
    await pause();
    expect(wrote("preview").at(-1)).not.toHaveProperty("preconditions");
    await waitFor(() => expect(wrote("estimate").at(-1)).not.toHaveProperty("preconditions"), {
      timeout: 3000,
    });
  });
});

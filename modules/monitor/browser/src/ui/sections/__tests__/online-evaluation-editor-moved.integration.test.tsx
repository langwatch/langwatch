/**
 * @vitest-environment jsdom
 *
 * An evaluation the upgrade moved onto a query that selects no variable, opened in the editor:
 * what it says the judge reads, what Test it sends, and what an unchanged save writes back.
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import {
  UiHostServicesContextProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { ModelSelectorToken, type ModelSelectorProps } from "@langwatch/model-provider-client";
import { MONITOR_MOVED_QUERY } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import {
  CASES,
  CODE_CASE,
  JUDGE,
  judgeOf,
  KEPT,
  PROMPT,
  saved,
  TRACE_ID,
} from "./online-evaluation-editor-moved.fixture.ts";

const NOTHING = "Nothing reaches the judge yet. Add a variable in What to evaluate.";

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

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: { gatewayGuardrails: { list: { useQuery: () => ({ data: [] }) } } },
}));
vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

beforeEach(resetStore);

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

/** The model picker the editor borrows, as a text box. */
function LentSelector({ model, onChange }: ModelSelectorProps) {
  return (
    <input
      aria-label="Judge model"
      value={model}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const SERVICES: UiHostServices = {
  ...createUiHostServicesFromHost({
    route: () => ({ params: {}, query: {} }),
    navigate: () => void 0,
  }),
  declarations: uiDeclarations([
    {
      name: "model-provider",
      installation: {
        capabilities: {},
        lends: [{ token: ModelSelectorToken, load: async () => ({ default: LentSelector }) }],
      },
    },
  ]),
};

async function open(monitor: unknown, screenShown = <EditOnlineEvaluationScreen />) {
  store.saved = monitor;
  renderWithMonitorHost(
    screenShown,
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

describe.each(CASES)("given $kind, moved at $level level with $stored mappings", (moved) => {
  const level = moved.level === "thread" ? "conversation" : "trace";

  /** @scenario "Test it lists and judges what a moved evaluation reads" */
  it("judges the evaluation's own mappings", async () => {
    await open(saved(moved));
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("test")).toHaveLength(1));
    const isWorkflow = moved.evaluator.type === "workflow";
    const evaluatorType = isWorkflow ? "custom/workflow_1" : moved.checkType;
    expect(wrote("test")[0]).toMatchObject({
      draft: { level, evaluatorType, mappings: moved.mappings },
    });
    expect(await screen.findByTestId("test-verdict")).toHaveTextContent("pass");
    await user().click(screen.getByTestId(`test-row-${TRACE_ID}`));
    expect(screen.getByTestId(`test-detail-${TRACE_ID}`)).toHaveTextContent(
      "How much is the stay?",
    );
  });
});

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

describe("given an unedited check the upgrade moved, without saved mappings", () => {
  const prompt = "Answer true if {{output}} is in another language than {{input}}.";
  const evaluator = judgeOf("langevals/llm_boolean", { ...PROMPT, prompt });
  const monitor = saved({ ...JUDGE, evaluator, mappings: null }, { asksMovedQuestion: true });

  /** @scenario "Test it and a backtest send a moved check what its online run sends" */
  it("names the plain input, and lists the traces with the judge that reads it", async () => {
    await open(monitor);

    expect(screen.getByTestId("own-inputs")).toHaveTextContent("input from the trace's input");
    expect(screen.getByTestId("own-inputs")).not.toHaveTextContent("whole trace");
    expect(wrote("preview").at(-1)).toMatchObject({
      mapped: { mappings: null, evaluatorId: "evaluator_saved", settings: { prompt } },
    });
  });

  /** @scenario "Test it and a backtest send a moved check what its online run sends" */
  it("names the whole trace once the draft changes the question", async () => {
    await open(monitor);
    const text = `${prompt} Be strict.`;
    fireEvent.change(await screen.findByTestId("judge-prompt"), { target: { value: text } });
    await pause();

    expect(screen.getByTestId("own-inputs")).toHaveTextContent("input from the whole trace");
    const { mapped } = wrote("preview").at(-1) as { mapped: { settings: object } };
    expect(mapped).not.toHaveProperty("evaluatorId");
    expect(mapped.settings).not.toHaveProperty("prompt");
  });
});

describe("given a moved evaluation whose prompt reads a field its mapping fills", () => {
  const thread = { type: "thread", source: "formatted_traces" };
  const settings = { ...PROMPT, prompt: "Were the user's questions answered? {{conversation}}" };
  const conversation = {
    ...JUDGE,
    evaluator: judgeOf("langevals/llm_boolean", settings),
    mappings: { mapping: { conversation: thread }, expansions: [] },
  };

  /** @scenario "A moved evaluation of a conversation saves with another model" */
  it("saves with another model, and keeps its prompt, mappings and query", async () => {
    const monitor = saved(conversation);
    await open(
      monitor,
      <UiHostServicesContextProvider value={SERVICES}>
        <EditOnlineEvaluationScreen />
      </UiHostServicesContextProvider>,
    );
    expect(screen.getByTestId("own-inputs")).toHaveTextContent(
      "conversation from the whole conversation",
    );
    const model = await screen.findByRole("textbox", { name: "Judge model" });
    fireEvent.change(model, { target: { value: "openai/gpt-5-mini" } });
    await save();
    await user().click(await screen.findByTestId("save-version"));

    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).toMatchObject({
      config: { settings: { model: "openai/gpt-5-mini", prompt: settings.prompt } },
    });
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    const { query } = monitor;
    expect(wrote("monitors.update")[0]).toMatchObject({ query, mappings: conversation.mappings });
  });

  /** @scenario "A moved evaluation of a conversation saves with another model" */
  it("is still refused while the prompt reads a field nothing fills", async () => {
    const other = { ...settings, prompt: "Is {{answer}} right? {{conversation}}" };
    await open(saved({ ...conversation, evaluator: judgeOf("langevals/llm_boolean", other) }));
    await save();

    expect(screen.getByTestId("how-to-judge")).toHaveTextContent(
      "The prompt reads {{answer}}, which the query does not select.",
    );
    expect(wrote("monitors.update")).toEqual([]);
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
    expect(screen.getByTestId("run-test")).toBeDisabled();
    const listings = wrote("preview").length;
    await save();
    expect(wrote("preview")).toHaveLength(listings);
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

  /** @scenario "Conditions no run can read show under Only when and judge nothing" */
  it("shows a stored {} and sends a condition no trace meets, until it is removed", async () => {
    await open(saved(JUDGE, { preconditions: {}, preconditionsAfterQuery: true }));
    const block = within(screen.getByTestId("only-when"));
    expect(block.getByTestId("only-when-note")).toHaveTextContent(
      "This condition cannot be read, so nothing is judged. Remove it to judge everything the query matches.",
    );
    const unmet = [{ field: "traces.error", rule: "is", value: "query_only" }];
    expect(wrote("preview").at(-1)).toMatchObject({ preconditions: unmet });
    expect(wrote("estimate").at(-1)).toMatchObject({ preconditions: unmet });
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]?.preconditions).toEqual({});

    await user().click(block.getByRole("button", { name: "Remove" }));
    await pause();
    expect(screen.queryByTestId("only-when")).toBeNull();
    expect(wrote("preview").at(-1)).not.toHaveProperty("preconditions");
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

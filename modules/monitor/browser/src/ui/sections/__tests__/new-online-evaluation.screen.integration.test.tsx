import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
/**
 * @vitest-environment jsdom
 *
 * The online evaluation editor's What to evaluate section and the cost strip under it, over a
 * describe that parses the statements these tests write.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 * @see modules/monitor/specs/monitor-dependent-evaluations.feature
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";

type Issue = {
  field: "query";
  code: string;
  message: string;
  at?: { line: number; column: number };
};

type PlanInput = Parameters<typeof deriveMonitorMatchPlan>[0];
type Expression = PlanInput["conditions"][number]["expression"];

const state = vi.hoisted(() => ({
  describeFails: false,
  refuses: undefined as string | undefined,
  pendingFor: undefined as string | undefined,
  estimate: undefined as unknown,
  estimateFails: false,
  described: [] as string[],
  estimated: [] as string[],
  estimatedEngine: undefined as unknown,
  projectMonitors: [] as { id: string; name: string; matchPlan: { runsAfter: string[] } | null }[],
  fieldNames: undefined as unknown,
}));

const column = (name: string): Expression => ({ kind: "column", name });
const literal = (value: string | number): Expression => ({ kind: "literal", value });
const call = (name: string, ...args: Expression[]): Expression => ({
  kind: "call",
  name,
  arguments: args,
});

/** A condition on the result of evaluation `id`, as the describe parse draws it. */
const afterEvaluation = (id: string, answer: Expression): Expression => ({
  kind: "call",
  name: "in",
  arguments: [
    column("TraceId"),
    {
      kind: "subquery",
      view: "evaluations",
      columns: ["TraceId"],
      conditions: [
        { text: "", expression: call("equals", column("EvaluatorId"), literal(id)) },
        { text: "", expression: answer },
      ],
    },
  ],
});

/** A condition on the trace's spans, as the describe parse draws it. */
const onSpans = (...conditions: Expression[]): Expression => ({
  kind: "call",
  name: "in",
  arguments: [
    column("TraceId"),
    {
      kind: "subquery",
      view: "spans",
      columns: ["TraceId"],
      conditions: conditions.map((expression) => ({ text: "", expression })),
    },
  ],
});

const spanAttribute = (key: string): Expression =>
  call("arrayElement", column("SpanAttributes"), literal(key));

/** What LangWatchQL describes for each condition these tests write: its expression tree. */
const DESCRIBED_CONDITIONS: Readonly<Record<string, Expression>> = {
  "Attributes['langwatch.origin'] IN ('', 'application')": call(
    "in",
    call("arrayElement", column("Attributes"), literal("langwatch.origin")),
    { kind: "literal", value: ["", "application"] },
  ),
  "Attributes['metadata.channel'] = 'web'": call(
    "equals",
    call("arrayElement", column("Attributes"), literal("metadata.channel")),
    literal("web"),
  ),
  "positionCaseInsensitive(CapturedInput, 'refund') > 0": call(
    "greater",
    call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
    literal(0),
  ),
  "SpanCount * 2 > 9": call(
    "greater",
    call("multiply", column("SpanCount"), literal(2)),
    literal(9),
  ),
  "TotalCost = 0": call("equals", column("TotalCost"), literal(0)),
  "(TotalCost > 0.01 OR TraceName = 'checkout')": call(
    "or",
    call("greater", column("TotalCost"), literal(0.01)),
    call("equals", column("TraceName"), literal("checkout")),
  ),
  "(TotalCost > 0.02 OR TraceName = 'checkout')": call(
    "or",
    call("greater", column("TotalCost"), literal(0.02)),
    call("equals", column("TraceName"), literal("checkout")),
  ),
  "TotalCost > 1": call("greater", column("TotalCost"), literal(1)),
  "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'issue_refund')":
    onSpans(
      call("equals", spanAttribute("langwatch.span.type"), literal("tool")),
      call("equals", column("SpanName"), literal("issue_refund")),
    ),
  "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')":
    onSpans(call("equals", spanAttribute("langwatch.conversation.ended"), literal("true"))),
  "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Label = 'unresolved')":
    afterEvaluation("monitor_task", call("equals", column("Label"), literal("unresolved"))),
  "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Passed = 0)":
    afterEvaluation("monitor_task", call("equals", column("Passed"), literal(0))),
};

/** The WHERE's top-level AND conditions: an AND inside parentheses stays in its condition. */
function conjunctsOf(where: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  const words = where.split(/(\s+AND\s+)/);
  for (const word of words) {
    if (/^\s+AND\s+$/.test(word) && depth === 0) {
      items.push(current.trim());
      current = "";
      continue;
    }
    for (const char of word) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
    }
    current += word;
  }
  items.push(current.trim());
  return items.filter(Boolean);
}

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
  return items.map((text) => {
    const alias = /\s+AS\s+(\w+)$/i.exec(text)?.[1] ?? null;
    const appFunction = /^(llm_readable_trace|span_output)\(/.exec(text)?.[1] ?? null;
    return { text, alias, appFunction };
  });
}

/**
 * Describe as the server answers it: the WHERE split into its conjuncts, each with its scripted
 * expression tree, the selections, and the plan the real vocabulary derives from them.
 */
function describeStatement(query: string) {
  if (state.refuses !== undefined && query.includes(state.refuses)) {
    return {
      valid: false as const,
      issues: [
        { field: "query", code: "UNSUPPORTED", message: `${state.refuses} is not allowed here.` },
      ] satisfies Issue[],
    };
  }
  if (/^SELEC\s/.test(query)) {
    return {
      valid: false as const,
      issues: [
        {
          field: "query",
          code: "SYNTAX_ERROR",
          message: "Syntax error near SELEC.",
          at: { line: 1, column: 1 },
        },
      ] satisfies Issue[],
    };
  }
  const body = query.replace(/--[^\n]*/g, " ");
  const [select = "", rest = ""] = body.split(/\sFROM\s+traces\b/i);
  const tail = /\s(?:GROUP BY|ORDER BY|HAVING|LIMIT)\s[\s\S]*$/i;
  const where = /^\s*WHERE\s+([\s\S]*)$/i.exec(rest.replace(tail, ""))?.[1];
  const conditions = conjunctsOf(where ?? "").map((text) => {
    const expression = DESCRIBED_CONDITIONS[text];
    if (!expression) throw new Error(`No described expression for ${text}`);
    return { text, expression };
  });
  return {
    valid: true as const,
    matchPlan: deriveMonitorMatchPlan({
      level: "trace",
      conditions,
      selections: selectionsOf(select),
      endRule: null,
      endConditions: [],
    }),
  };
}

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: {
    plan: { getActivePlan: { useQuery: () => ({ data: undefined }) } },
    // How to judge and Save sit on the same screen; nothing here picks an engine or saves.
    useUtils: () => ({}),
    user: {
      getDismissedTours: {
        useQuery: () => ({ data: { tours: ["online_evaluation_editor"] } }),
      },
      dismissTour: { useMutation: () => ({}) },
    } as never,
    modelProvider: {
      getResolvedDefault: { useQuery: () => ({ data: null, isError: false }) },
      listAllForProjectForFrontend: { useQuery: () => ({ data: [], isError: false }) },
      listDecisionModelsForProject: {
        useQuery: () => ({ data: [], isFetching: false, isError: false }),
      },
    },
    evaluators: {
      create: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      update: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      checkUpdate: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      assignLabel: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      getCreationAllowance: { useQuery: () => ({ data: undefined }) },
      getAll: { useQuery: () => ({ data: [], isError: false, refetch: vi.fn() }) },
      listVersions: { useQuery: () => ({ data: undefined, isLoading: false, isError: false }) },
    },
    monitors: {
      getAllForProject: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? state.projectMonitors : undefined,
          isFetching: false,
          isError: false,
        }),
      },
      create: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      update: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      getPiiCheckTerms: { useQuery: () => ({ data: undefined, isError: false }) },
      rewriteQuery: { useMutation: () => ({ isPending: false, isError: false }) },
      describeQuery: {
        useQuery: (input: { query: string }, options: { enabled: boolean }) => {
          if (!options.enabled)
            return { data: undefined, isFetching: false, isError: false, refetch: () => {} };
          if (state.described.at(-1) !== input.query) state.described.push(input.query);
          if (state.pendingFor !== undefined && input.query.includes(state.pendingFor)) {
            return { data: undefined, isFetching: true, isError: false, refetch: () => {} };
          }
          if (state.describeFails) {
            return { data: undefined, isFetching: false, isError: true, refetch: () => {} };
          }
          return {
            data: describeStatement(input.query),
            isFetching: false,
            isError: false,
            refetch: () => {},
          };
        },
      },
    },
    // The editor reads the decision models for the strip once a Decision model is picked.
    instantEval: {
      access: {
        useQuery: () => ({ data: { hostedReleased: true }, isFetching: false, isError: false }),
      },
    },
    traces: {
      getFieldNames: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? state.fieldNames : undefined,
          isFetching: false,
          isError: false,
        }),
      },
    },
    evaluations: {
      availableEvaluators: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false }),
      },
      testEvaluator: { useMutation: () => ({}) },
      generateOnlineEvaluationSampleRows: { useMutation: () => ({}) },
      testOnlineEvaluation: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      previewOnlineEvaluationTest: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false }),
      },
      listOnlineEvaluationSummaries: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false }),
      },
      estimateOnlineEvaluationCost: {
        useQuery: (input: { query: string; engine: unknown }, options: { enabled: boolean }) => {
          if (!options.enabled) return { data: undefined, isFetching: false, isError: false };
          state.estimatedEngine = input.engine;
          if (state.estimated.at(-1) !== input.query) state.estimated.push(input.query);
          if (state.estimateFails) return { data: undefined, isFetching: false, isError: true };
          return { data: state.estimate, isFetching: false, isError: false };
        },
      },
    },
  },
}));

const ESTIMATE = {
  valid: true,
  window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
  traces: { perDay: 1200, isAtLeast: false },
  matched: { perDay: 212, isAtLeast: false },
  matchedUnit: "trace",
  calls: { perDay: 212, isAtLeast: false },
  costPerCallUsd: 0.0001,
  costPerDayUsd: 0.02,
  pricing: { basis: "decision_rate", tokensPerCall: 1200, sizedFrom: "sample" },
  countedAt: "2026-12-13T09:00:00Z",
  isCached: false,
};

beforeEach(() => {
  state.describeFails = false;
  state.refuses = undefined;
  state.pendingFor = undefined;
  state.estimate = ESTIMATE;
  state.estimateFails = false;
  state.described = [];
  state.estimated = [];
  state.estimatedEngine = undefined;
  state.projectMonitors = [];
  state.fieldNames = undefined;
});

function renderEditor({ editorEnabled = false }: { editorEnabled?: boolean } = {}) {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ editorEnabled }),
  );
}

const UNFILTERED =
  "SELECT TraceId,\n  CapturedInput AS input,\n  CapturedOutput AS output\nFROM traces";
const LIVE_APPLICATION = applicationTrafficConditionOf("trace");

const sentence = () => screen.getByTestId("plain-words-sentence");
const statementBox = () => screen.getByTestId("query-statement") as HTMLTextAreaElement;

/** Opens Add variable in the Variables tab and drills into the field picker, one name per step. */
async function addVariableField(...names: string[]) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByTestId("variables-add-variable"));
  await user.click(await screen.findByTestId("variable-field-search"));
  for (const name of names) await user.click(await screen.findByTestId(`field-option-${name}`));
}

async function openTab(name: string) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByText(name, { selector: "span" }));
}

/** Types a whole statement into the Query tab, as fast as typing goes. */
function typeStatement(text: string) {
  fireEvent.change(statementBox(), { target: { value: text.slice(0, 10) } });
  fireEvent.change(statementBox(), { target: { value: text.slice(0, 30) } });
  fireEvent.change(statementBox(), { target: { value: text } });
}

/** What the icon beside the estimated cost says on hover, once the estimate is in. */
async function expectCostHelp(text: string | RegExp) {
  const hover = userEvent.setup({ pointerEventsCheck: 0 });
  await waitFor(
    async () => {
      await hover.hover(screen.getByRole("button", { name: "How the cost is estimated" }));
      expect(screen.getByRole("tooltip")).toHaveTextContent(text);
    },
    { timeout: 4000 },
  );
}

describe("given a project with the editor on", () => {
  describe("when the editor opens", () => {
    /** @scenario "A new evaluation starts from a statement that reads the input and the output" */
    /** @scenario "A new evaluation says it reads the live application" */
    it("reads the input and the output in Simple and holds the same statement in Query", async () => {
      renderEditor();

      expect(sentence()).toHaveTextContent(
        "Every trace from your live application, not tests or simulations, the judge reads the input and the output.",
      );
      await openTab("Query");
      expect(statementBox().value).toBe(`${UNFILTERED}\nWHERE ${LIVE_APPLICATION}`);
    });

    /** @scenario "Removing the condition judges every trace" */
    it("judges every trace once the live application condition is removed", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(within(sentence()).getByTestId("plain-condition-0"));
      const form = await screen.findByTestId("condition-form");
      await user.click(within(form).getByRole("button", { name: "Remove" }));

      expect(sentence()).toHaveTextContent(
        "Every trace, the judge reads the input and the output.",
      );
      await openTab("Query");
      expect(statementBox().value).toBe(UNFILTERED);
    });

    it("reads a second condition after where", async () => {
      renderEditor();
      await openTab("Query");
      const typed = `${UNFILTERED}\nWHERE ${LIVE_APPLICATION}\n  AND TotalCost > 1`;
      typeStatement(typed);
      await waitFor(() => expect(state.described.at(-1)).toBe(typed));
      await openTab("Simple");

      expect(sentence()).toHaveTextContent(
        "Every trace from your live application, not tests or simulations, where Cost > $1, the judge reads",
      );
    });
  });

  describe("when a condition on a metadata attribute is typed in the Query tab", () => {
    /** @scenario "Typing in the Query tab is parsed after a pause" */
    it("asks describe once, for the last statement typed, and reads it as a token", async () => {
      renderEditor();
      await openTab("Query");
      const typed =
        "SELECT TraceId, CapturedInput AS input FROM traces WHERE Attributes['metadata.channel'] = 'web'";

      typeStatement(typed);

      await waitFor(() => expect(state.described.at(-1)).toBe(typed));
      expect(state.described.filter((query) => query !== state.described[0])).toEqual([typed]);
      await openTab("Simple");
      expect(within(sentence()).getByTestId("plain-condition-0")).toHaveTextContent(
        "Metadata channel = web",
      );
    });
  });

  describe("when the statement holds a condition the vocabulary does not know", () => {
    /** @scenario "A condition the vocabulary does not know is one Custom condition token" */
    it("shows one Custom condition token that carries the condition's SQL", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Query");
      typeStatement("SELECT TraceId, CapturedInput AS input FROM traces WHERE SpanCount * 2 > 9");
      await waitFor(() => expect(state.described.at(-1)).toContain("SpanCount * 2 > 9"));
      await openTab("Simple");

      const token = await within(sentence()).findByTestId("plain-condition-0");
      expect(token).toHaveTextContent("Custom condition");
      expect(token).toHaveAttribute("title", "SpanCount * 2 > 9");
      await user.click(token);
      expect(await screen.findByTestId("condition-sql")).toHaveTextContent("SpanCount * 2 > 9");
    });
  });

  describe("when a condition is added from the sentence", () => {
    /** @scenario "Adding a condition in Simple prints it into the query" */
    it("prints it into the WHERE and shows the token at once", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.describeFails = true;
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "input");
      await user.type(within(form).getByLabelText("Value"), "refund");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
        "Input mentions refund",
      );
      await openTab("Query");
      expect(statementBox().value).toContain(
        "AND positionCaseInsensitive(CapturedInput, 'refund') > 0",
      );
    });
  });

  describe("when Done is pressed on a metadata condition with no key", () => {
    /** @scenario "A condition form that cannot be printed names the input it is about" */
    it("marks the key input invalid and points it at the message", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "metadata");
      await user.type(within(form).getByLabelText("Value"), "web");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      const message = within(form).getByRole("alert");
      const key = within(form).getByLabelText("Metadata key");
      expect(message).toHaveTextContent("Name the metadata key.");
      expect(key).toHaveAttribute("aria-invalid", "true");
      expect(key).toHaveAttribute("aria-describedby", message.id);
      expect(within(form).getByLabelText("Value")).not.toHaveAttribute("aria-invalid");
    });
  });

  describe("when a filter is removed in the Variables tab", () => {
    /** @scenario "Removing a filter in Variables removes it from the query" */
    it("keeps only the other condition in the query", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Query");
      typeStatement(
        "SELECT TraceId, CapturedInput AS input FROM traces WHERE Attributes['metadata.channel'] = 'web' AND positionCaseInsensitive(CapturedInput, 'refund') > 0",
      );
      await waitFor(() => expect(state.described.at(-1)).toContain("refund"));
      await openTab("Variables");

      await user.click(
        await screen.findByRole("button", { name: "Remove Metadata channel = web" }),
      );
      await openTab("Query");

      expect(statementBox().value).not.toContain("metadata.channel");
      expect(statementBox().value).toContain(
        "WHERE positionCaseInsensitive(CapturedInput, 'refund') > 0",
      );
    });
  });

  describe("when a variable is added in the Variables tab", () => {
    /** @scenario "Adding a variable in Variables selects it in the query" */
    it("selects it in the query and Simple reads it", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Variables");

      await user.click(screen.getByTestId("variables-add-variable"));
      await user.click(await screen.findByTestId("variable-field-search"));
      expect(await screen.findByTestId("field-option-trace")).toBeInTheDocument();
      expect(screen.queryByTestId("field-option-conversation")).toBeNull();
      await user.click(screen.getByTestId("field-option-trace"));
      await openTab("Query");
      expect(statementBox().value).toContain("llm_readable_trace(TraceId, 8000) AS trace");

      await openTab("Simple");
      expect(sentence()).toHaveTextContent(
        "the judge reads the input, the output and the trace as readable text.",
      );
    });
  });

  describe("when Add variable is opened and the project's traces carry metadata and spans", () => {
    /** @scenario "Add variable offers every field the project's traces carry" */
    it("offers the trace's fields, metadata keys and span outputs, and selects each one", async () => {
      state.fieldNames = {
        spanNames: [{ key: "get_order", label: "get_order" }],
        metadataKeys: [
          { key: "customer_tier", label: "customer_tier" },
          { key: "user_id", label: "user_id" },
        ],
        evaluationNames: [],
      };
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor({ editorEnabled: true });
      await openTab("Variables");

      await user.click(screen.getByTestId("variables-add-variable"));
      await user.click(await screen.findByTestId("variable-field-search"));
      for (const field of [
        "input",
        "output",
        "trace",
        "tools",
        "trace_name",
        "metadata",
        "spans",
      ]) {
        expect(await screen.findByTestId(`field-option-${field}`)).toBeInTheDocument();
      }
      await user.click(screen.getByTestId("field-option-metadata"));
      expect(await screen.findByTestId("field-option-customer_tier")).toBeInTheDocument();
      expect(screen.queryByTestId("field-option-user_id")).toBeNull();
      await user.click(screen.getByTestId("field-option-customer_tier"));

      await addVariableField("spans", "get_order", "output");

      await user.click(screen.getByTestId("variables-add-variable"));
      const search = await screen.findByTestId("variable-field-search");
      await user.click(search);
      await user.type(search, "length(CapturedOutput)");
      await user.click(await screen.findByTestId("use-as-value-option"));

      await openTab("Query");
      expect(statementBox().value).toContain(
        "Attributes['metadata.customer_tier'] AS customer_tier",
      );
      expect(statementBox().value).toContain("span_output(TraceId, 'get_order', '$') AS get_order");
      expect(statementBox().value).toContain("length(CapturedOutput) AS variable");
    });
  });

  describe("when a variable in Simple is opened", () => {
    /** @scenario "A variable's details say what it reads in words, not the column" */
    it("says the judge reads it from the input, with no column name", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-variable-input"));

      const reads = await screen.findByTestId("variable-reads");
      expect(reads).toHaveTextContent("The judge reads {{input}} from the input.");
      expect(screen.getByRole("dialog", { name: "Variable details" })).not.toHaveTextContent(
        "CapturedInput",
      );
    });
  });

  describe("when the Variables tab is open", () => {
    /** @scenario "Variables has no second copy of the query" */
    it("offers no Show query switch and no statement under the rows", async () => {
      renderEditor();
      await openTab("Variables");
      expect(screen.getByTestId("variables-list")).toBeInTheDocument();
      expect(screen.queryByText("Show query")).toBeNull();
      expect(screen.queryByTestId("variables-show-query")).toBeNull();
      expect(screen.queryByTestId("query-statement")).toBeNull();
    });
  });

  describe("when a span output is added as a variable", () => {
    let user: ReturnType<typeof userEvent.setup>;
    let form: HTMLElement;

    beforeEach(async () => {
      user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor({ editorEnabled: true });
      await openTab("Variables");
      await user.click(screen.getByTestId("variables-add-variable"));
      await user.click(await screen.findByTestId("variable-source-span_output"));
      form = await screen.findByTestId("span-output-form");
    });

    /** @scenario "A member adds a span output variable" */
    it("selects span_output in the query and reads it in Variables and Simple", async () => {
      await user.type(within(form).getByLabelText("Span name"), "get_order");
      await user.clear(within(form).getByLabelText("Path"));
      await user.type(within(form).getByLabelText("Path"), "$.status");
      await user.click(within(form).getByRole("button", { name: "Add" }));

      expect(await screen.findByTestId("mapping-input-status")).toHaveValue(
        "span_output(TraceId, 'get_order', '$.status')",
      );
      await openTab("Query");
      expect(statementBox().value).toContain(
        "span_output(TraceId, 'get_order', '$.status') AS status",
      );
      await openTab("Simple");
      expect(sentence()).toHaveTextContent("the get_order output at $.status as status");
    });

    /** @scenario "A span output form with no span name names the input it is about" */
    it("names the missing span name beside its input and adds nothing", async () => {
      await user.click(within(form).getByRole("button", { name: "Add" }));

      const message = within(form).getByRole("alert");
      expect(message).toHaveTextContent("Name the span.");
      expect(within(form).getByLabelText("Span name")).toHaveAttribute(
        "aria-describedby",
        message.id,
      );
      await openTab("Query");
      expect(statementBox().value).not.toContain("span_output");
    });
  });

  describe("when the tools called are added as a variable", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Variables");
      await user.click(screen.getByTestId("variables-add-variable"));
      await user.click(await screen.findByTestId("variable-field-search"));
    });

    /** @scenario "A member adds the tools a trace called as a variable" */
    it("selects tool_names in the query and reads it in Simple", async () => {
      await user.click(await screen.findByTestId("field-option-tools"));

      expect(await screen.findByTestId("variable-name-tools")).toBeInTheDocument();
      expect(screen.getByTestId("variables-mapping")).toHaveTextContent("tools");
      await openTab("Query");
      expect(statementBox().value).toContain("tool_names(TraceId) AS tools");
      await openTab("Simple");
      expect(sentence()).toHaveTextContent("the tools called");
    });

    /** @scenario "The variable menu offers Tools called wherever the editor is on" */
    it("offers tools called wherever the editor is on", async () => {
      expect(await screen.findByTestId("field-option-trace")).toBeInTheDocument();
      expect(screen.getByTestId("field-option-tools")).toBeInTheDocument();
    });
  });

  describe("when a statement describe refuses is typed", () => {
    /** @scenario "A statement that does not parse keeps the last good sentence and names the issue" */
    it("names the issue with its place and keeps the last sentence that parsed", async () => {
      renderEditor();
      await openTab("Query");

      typeStatement("SELEC TraceId FROM traces");

      const issue = await screen.findByTestId("query-issue");
      expect(issue).toHaveTextContent("Line 1, column 1");
      expect(issue).toHaveTextContent("Syntax error near SELEC.");
      await openTab("Simple");
      expect(screen.getByTestId("what-words-stale")).toHaveTextContent(
        "The query has an issue on line 1.",
      );
      expect(sentence()).toHaveTextContent("the judge reads the input and the output.");
      expect(screen.getByTestId("plain-add-condition")).toBeDisabled();
    });
  });

  describe("when a statement written in words is refused", () => {
    /** @scenario "A statement written in words that does not parse names the issue where it was written" */
    it("names the issue in Simple, keeps the words editable and opens Query on request", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.refuses = "llm_readable_trace";
      renderEditor();

      await user.click(screen.getByTestId("plain-add-variable"));
      await user.click(await screen.findByTestId("variable-field-search"));
      await user.click(await screen.findByTestId("field-option-trace"));

      const issue = await screen.findByTestId("what-words-issue");
      expect(issue).toHaveTextContent("This query cannot be saved.");
      expect(issue).toHaveTextContent("llm_readable_trace is not allowed here.");
      expect(screen.getByTestId("plain-add-condition")).toBeEnabled();
      await expectCostHelp("Estimated once the query parses");

      await user.click(within(issue).getByRole("button", { name: "Open Query" }));
      expect(await screen.findByTestId("query-issue")).toHaveTextContent(
        "llm_readable_trace is not allowed here.",
      );
    });
  });

  describe("when a refused words edit is followed by a Query statement that does not parse", () => {
    /** @scenario "A statement that does not parse keeps the last good sentence and names the issue" */
    it("shows the last statement that parsed, not the refused words", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.refuses = "llm_readable_trace";
      renderEditor();
      await user.click(screen.getByTestId("plain-add-variable"));
      await user.click(await screen.findByTestId("variable-field-search"));
      await user.click(await screen.findByTestId("field-option-trace"));
      await screen.findByTestId("what-words-issue");

      await openTab("Query");
      typeStatement("SELEC TraceId FROM traces");
      const issue = await screen.findByTestId("query-issue");
      expect(statementBox().getAttribute("aria-describedby")).toBe(issue.id);
      await openTab("Simple");

      expect(screen.getByTestId("what-words-stale")).toBeInTheDocument();
      expect(sentence()).toHaveTextContent("the judge reads the input and the output.");
      expect(sentence()).not.toHaveTextContent("the trace as readable text");
    });
  });

  describe("when a refused words edit is undone by typing back the statement that parsed", () => {
    /** @scenario "A statement written in words that does not parse names the issue where it was written" */
    it("makes the words editable again with no issue shown", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.refuses = "llm_readable_trace";
      renderEditor();
      await openTab("Query");
      const parsed = statementBox().value;
      await openTab("Simple");
      await user.click(screen.getByTestId("plain-add-variable"));
      await user.click(await screen.findByTestId("variable-field-search"));
      await user.click(await screen.findByTestId("field-option-trace"));
      await screen.findByTestId("what-words-issue");

      await openTab("Query");
      typeStatement(parsed);
      await waitFor(() => expect(state.described.at(-1)).toBe(parsed));
      await openTab("Simple");

      await waitFor(() => expect(screen.getByTestId("plain-add-condition")).toBeEnabled());
      expect(screen.queryByTestId("what-words-stale")).toBeNull();
      expect(screen.queryByTestId("what-words-issue")).toBeNull();
    });
  });

  describe("when the Query tab is cleared", () => {
    /** @scenario "An empty statement is not sent" */
    it("sends nothing and asks for a statement", async () => {
      renderEditor();
      await openTab("Query");
      await waitFor(() => expect(state.described).toHaveLength(1));

      fireEvent.change(statementBox(), { target: { value: "" } });
      await act(() => new Promise((resolve) => setTimeout(resolve, 400)));

      expect(state.described).toHaveLength(1);
      expect(screen.getByTestId("what-empty")).toHaveTextContent("Write a statement over traces");
    });
  });

  describe("when describe fails to answer", () => {
    /** @scenario "A parse that fails to answer says so and offers a retry" */
    it("says the query could not be checked and offers Retry", async () => {
      state.describeFails = true;
      renderEditor();
      await openTab("Query");

      typeStatement("SELECT TraceId FROM traces WHERE TotalCost > 1");

      const failed = await screen.findByTestId("what-check-failed");
      expect(failed).toHaveTextContent("Couldn't check the query.");
      expect(within(failed).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });
  });

  describe("when the statement parses", () => {
    /** @scenario "The cost strip estimates the statement after a pause" */
    it("shows matched traces, model calls and cost a day, and the window counted", async () => {
      renderEditor();

      const strip = screen.getByTestId("cost-strip");
      await waitFor(() => expect(strip).toHaveTextContent("212 a day"), { timeout: 3000 });
      expect(within(strip).getByText("Matched")).toBeInTheDocument();
      expect(within(strip).getByText("Model calls")).toBeInTheDocument();
      expect(strip).toHaveTextContent("$0.02 a day");
      await expectCostHelp("Estimated on the last 7 days");
    });
  });

  describe("when the Decision model was priced as a routed call", () => {
    /** @scenario "The cost strip names no engine before one is picked" */
    it("names no model while no engine is picked, whatever the basis", async () => {
      const { unmount } = renderEditor();
      await expectCostHelp(/^Estimated on the last 7 days$/);
      unmount();

      state.estimate = {
        ...ESTIMATE,
        pricing: { ...ESTIMATE.pricing, basis: "decision_rate", detail: "routed_judge_price" },
      };
      renderEditor();
      await expectCostHelp(/^Estimated on the last 7 days$/);
    });
  });

  describe("when no engine is picked yet", () => {
    /** @scenario "A draft with no engine yet is priced as a yes or no Decision model" */
    it("asks for a Decision model with no kind named, which reads as yes or no", async () => {
      renderEditor();
      await waitFor(() => expect(state.estimatedEngine).toEqual({ kind: "decision" }), {
        timeout: 3000,
      });
    });
  });

  describe("when the estimate answers an issue, or fails", () => {
    /** @scenario "The cost strip says when it cannot estimate" */
    it("shows no figures and says why", async () => {
      state.estimate = {
        valid: false,
        issues: [
          {
            field: "query",
            code: "estimate_unavailable",
            message: "The estimate is not on for this project.",
          },
        ],
      };
      const { unmount } = renderEditor();
      await waitFor(
        () =>
          expect(screen.getByTestId("cost-strip-note")).toHaveTextContent(
            "The estimate is not on for this project.",
          ),
        { timeout: 3000 },
      );
      expect(screen.getByTestId("cost-strip")).not.toHaveTextContent("a day");
      unmount();

      state.estimateFails = true;
      renderEditor();
      await waitFor(
        () =>
          expect(screen.getByTestId("cost-strip-note")).toHaveTextContent(
            "Couldn't estimate the cost.",
          ),
        { timeout: 3000 },
      );
    });
  });

  describe("when a condition uses an operator its field's form does not offer", () => {
    /** @scenario "A condition the field's form cannot write shows its SQL instead of a form" */
    it("names the condition by its kind and opens its SQL, not a form with another operator", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Query");
      typeStatement("SELECT TraceId, CapturedInput AS input FROM traces WHERE TotalCost = 0");
      await waitFor(() => expect(state.described.at(-1)).toContain("TotalCost = 0"));
      await openTab("Simple");

      const token = await within(sentence()).findByTestId("plain-condition-0");
      expect(token).toHaveTextContent("Trace condition");
      await user.click(token);
      expect(await screen.findByTestId("condition-sql")).toHaveTextContent("TotalCost = 0");
      expect(screen.queryByTestId("condition-form")).toBeNull();
    });
  });

  describe("when a typed statement holds a clause the words cannot show", () => {
    /** @scenario "A query the words cannot show in full opens in Query with Simple closed" */
    it("closes Simple and leaves the parts out of Variables until the clause is gone", async () => {
      renderEditor();
      await openTab("Query");
      const whole = "SELECT TraceId, CapturedInput AS input FROM traces WHERE TotalCost > 1";
      const typed = `${whole} ORDER BY TotalCost`;
      typeStatement(typed);
      const simple = () => screen.getByRole("radio", { name: "Simple" });
      await waitFor(() => expect(simple()).toBeDisabled());

      await openTab("Variables");
      expect(screen.queryByText("Only when")).toBeNull();
      expect(screen.queryByTestId("variables-add-variable")).toBeNull();

      await openTab("Query");
      expect(statementBox().value).toBe(typed);
      typeStatement(whole);
      await waitFor(() => expect(simple()).toBeEnabled());
      expect(statementBox().value).toBe(whole);
    });
  });

  describe("when describe has not answered by the time the estimate's pause ends", () => {
    /** @scenario "The cost strip counts only a statement describe has accepted" */
    it("counts nothing for the statement until describe accepts it", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await waitFor(() => expect(state.estimated).toHaveLength(1), { timeout: 3000 });
      state.pendingFor = "refund";

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "input");
      await user.type(within(form).getByLabelText("Value"), "refund");
      await user.click(within(form).getByRole("button", { name: "Done" }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 1200)));

      expect(state.described.at(-1)).toContain("refund");
      expect(state.estimated.some((query) => query.includes("refund"))).toBe(false);
      await expectCostHelp("Estimated once the query parses");
    });
  });

  describe("when the estimate is a floor, under a cent, unpriced or counted on one day", () => {
    /** @scenario "The cost strip says when a figure is a floor, under a cent or not priced" */
    it("says at least, under $0.01, Not priced and the last 24 hours", async () => {
      const floor = {
        ...ESTIMATE,
        window: { days: 1, start: "2026-12-12T09:00:00Z", end: "2026-12-13T09:00:00Z" },
        matched: { perDay: 5000, isAtLeast: true },
        calls: { perDay: 5000, isAtLeast: true },
        costPerDayUsd: 0,
      };
      state.estimate = floor;
      const { unmount } = renderEditor();
      const strip = screen.getByTestId("cost-strip");
      await waitFor(() => expect(strip).toHaveTextContent("at least 5,000 a day"), {
        timeout: 3000,
      });
      expect(strip).toHaveTextContent("at least $0.00 a day");
      await expectCostHelp("Estimated on the last 24 hours");
      unmount();

      // Calls that cost nothing cost exactly nothing, however many there are.
      state.estimate = { ...floor, costPerCallUsd: 0 };
      const free = renderEditor();
      const freeStrip = screen.getByTestId("cost-strip");
      await waitFor(() => expect(freeStrip).toHaveTextContent("$0.00 a day"), { timeout: 3000 });
      expect(freeStrip).not.toHaveTextContent("at least $0.00 a day");
      free.unmount();

      state.estimate = { ...ESTIMATE, costPerDayUsd: 0.004 };
      const small = renderEditor();
      await waitFor(
        () => expect(screen.getByTestId("cost-strip")).toHaveTextContent("under $0.01 a day"),
        { timeout: 3000 },
      );
      small.unmount();

      state.estimate = { ...ESTIMATE, costPerCallUsd: null, costPerDayUsd: null };
      renderEditor();
      await waitFor(
        () => expect(screen.getByTestId("cost-strip")).toHaveTextContent("Not priced"),
        {
          timeout: 3000,
        },
      );
    });
  });

  describe("given the micro-batch runs", () => {
    const CUSTOM = "TotalCost > 0.01 OR TraceName = 'checkout'";

    /** @scenario "A member writes a custom condition" */
    it("writes a custom condition into the WHERE, wrapped, as one Custom condition token", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor({ editorEnabled: true });

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "custom");
      fireEvent.change(within(form).getByLabelText("SQL condition"), {
        target: { value: CUSTOM },
      });
      await user.click(within(form).getByRole("button", { name: "Done" }));

      expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
        "Custom condition",
      );
      await openTab("Query");
      expect(statementBox().value).toContain(`AND (${CUSTOM})`);
    });

    /** @scenario "A custom condition opens as editable SQL" */
    it("opens a custom condition's SQL in an editable box and writes the edit back", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor({ editorEnabled: true });
      await openTab("Query");
      typeStatement(`SELECT TraceId, CapturedInput AS input FROM traces WHERE (${CUSTOM})`);
      await waitFor(() => expect(state.described.at(-1)).toContain(CUSTOM));
      await openTab("Simple");

      await user.click(await within(sentence()).findByTestId("plain-condition-0"));
      const form = await screen.findByTestId("condition-form");
      const box = within(form).getByLabelText("SQL condition") as HTMLTextAreaElement;
      expect(box.value).toBe(`(${CUSTOM})`);
      fireEvent.change(box, { target: { value: "(TotalCost > 0.02 OR TraceName = 'checkout')" } });
      await user.click(within(form).getByRole("button", { name: "Done" }));

      await openTab("Query");
      expect(statementBox().value).toContain("WHERE (TotalCost > 0.02 OR TraceName = 'checkout')");
    });

    /** @scenario "A custom condition with no SQL names the box" */
    it("asks for the SQL when Done is pressed on an empty custom condition", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor({ editorEnabled: true });

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "custom");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      const message = within(form).getByRole("alert");
      expect(message).toHaveTextContent("Write the condition in SQL.");
      expect(within(form).getByLabelText("SQL condition")).toHaveAttribute(
        "aria-describedby",
        message.id,
      );
    });

    /** @scenario "A member keeps only traces that called a tool" */
    it("writes a Tool called condition into the WHERE and reads it in words", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "tool");
      await user.type(within(form).getByLabelText("Value"), "issue_refund");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      await waitFor(() => expect(state.described.at(-1)).toContain("issue_refund"));
      await waitFor(() =>
        expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
          "Tool called = issue_refund",
        ),
      );
      await openTab("Query");
      expect(statementBox().value).toContain(
        "AND TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'issue_refund')",
      );
    });

    /** @scenario "A member keeps only traces whose conversation ended" */
    it("writes a Conversation ended condition with no value", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "conversation_ended");
      expect(within(form).queryByLabelText("Value")).toBeNull();
      expect(within(form).getByLabelText("Ends when a trace marks it ended")).toBeChecked();
      expect(within(form).getByLabelText("Ends after quiet minutes")).not.toBeChecked();
      await user.click(within(form).getByRole("button", { name: "Done" }));

      await waitFor(() => expect(state.described.at(-1)).toContain("langwatch.conversation.ended"));
      await waitFor(() =>
        expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
          "Conversation ended",
        ),
      );
      await openTab("Query");
      expect(statementBox().value).toContain(
        "AND TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')",
      );
    });

    /** @scenario "A conversation that ends when it goes quiet is judged as a conversation" */
    it("moves to the conversation level with the quiet minutes picked", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "conversation_ended");
      await user.click(within(form).getByLabelText("Ends when a trace marks it ended"));
      await user.click(within(form).getByRole("button", { name: "Done" }));
      expect(within(form).getByRole("alert")).toHaveTextContent("Pick at least one way");

      await user.click(within(form).getByLabelText("Ends when a trace marks it ended"));
      await user.click(within(form).getByLabelText("Ends after quiet minutes"));
      expect(form).toHaveTextContent("Judges each conversation once it ends");
      const minutes = within(form).getByLabelText("Quiet minutes");
      await user.clear(minutes);
      await user.type(minutes, "10");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      await waitFor(() => expect(sentence()).toHaveTextContent("Every ended conversation"));
      await user.click(screen.getByTestId("plain-level"));
      expect(await screen.findByTestId("end-rule-quiet-minutes")).toHaveValue("10");
      expect(screen.getByLabelText("Ends when a trace marks it ended")).toBeChecked();
    });

    /** @scenario "A condition changed into a conversation that goes quiet leaves the statement" */
    it("takes the edited condition out as the evaluation moves to conversations", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "tool");
      await user.type(within(form).getByLabelText("Value"), "issue_refund");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      await user.click(await within(sentence()).findByTestId("plain-condition-1"));
      const edited = await screen.findByTestId("condition-form");
      await user.selectOptions(within(edited).getByLabelText("Field"), "conversation_ended");
      await user.click(within(edited).getByLabelText("Ends after quiet minutes"));
      await user.click(within(edited).getByRole("button", { name: "Done" }));

      await waitFor(() => expect(sentence()).toHaveTextContent("Every ended conversation"));
      expect(within(sentence()).queryByTestId("plain-condition-1")).toBeNull();
      await openTab("Query");
      expect(statementBox().value).not.toContain("issue_refund");
    });

    /** @scenario "Conversation ended keeps the conditions the member sees, not those the level had before" */
    it("keeps a condition added since the conversation level was last picked", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await user.click(screen.getByTestId("plain-level"));
      await user.click(within(await screen.findByTestId("level-picker")).getByText("Conversation"));
      await waitFor(() => expect(sentence()).toHaveTextContent("Every ended conversation"));
      await user.click(within(await screen.findByTestId("level-picker")).getByText("Trace"));
      await waitFor(() => expect(sentence()).not.toHaveTextContent("Every ended conversation"));
      await user.keyboard("{Escape}");

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.type(within(form).getByLabelText("Metadata key"), "channel");
      await user.type(within(form).getByLabelText("Value"), "web");
      await user.click(within(form).getByRole("button", { name: "Done" }));
      await within(sentence()).findByTestId("plain-condition-1");

      await user.click(screen.getByTestId("plain-add-condition"));
      const ends = await screen.findByTestId("condition-form");
      await user.selectOptions(within(ends).getByLabelText("Field"), "conversation_ended");
      await user.click(within(ends).getByLabelText("Ends after quiet minutes"));
      await user.click(within(ends).getByRole("button", { name: "Done" }));

      await waitFor(() => expect(sentence()).toHaveTextContent("Every ended conversation"));
      await openTab("Query");
      expect(statementBox().value).toContain("FROM conversations");
      expect(statementBox().value).toContain("web");
    });

    /** @scenario "A condition left half written is there when the form opens again" */
    it("opens again on what was filled in, and empty after Done", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "input");
      await user.type(within(form).getByLabelText("Value"), "refund");
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("condition-form")).toBeNull());

      await user.click(screen.getByTestId("plain-add-condition"));
      const again = await screen.findByTestId("condition-form");
      expect(within(again).getByLabelText("Field")).toHaveValue("input");
      expect(within(again).getByLabelText("Value")).toHaveValue("refund");
      await user.click(within(again).getByRole("button", { name: "Done" }));
      await waitFor(() => expect(screen.queryByTestId("condition-form")).toBeNull());

      await user.click(screen.getByTestId("plain-add-condition"));
      const next = await screen.findByTestId("condition-form");
      expect(within(next).getByLabelText("Field")).toHaveValue("metadata");
      expect(within(next).getByLabelText("Value")).toHaveValue("");
    });

    /** @scenario "The form offers Tool called and Conversation ended wherever the editor is on" */
    it("offers Tool called and Conversation ended wherever the editor is on", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      const fields = within(within(form).getByLabelText("Field")).getAllByRole("option");
      const labels = fields.map((option) => option.textContent);
      expect(labels).toContain("Tool called");
      expect(labels).toContain("Conversation ended");
    });
  });

  describe("when the member edits a variable on the mapping rows", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Variables");
    });

    /** @scenario "A variable's source is changed on the shared mapping picker" */
    it("reads the output under the input's name, with the name as a variable badge", async () => {
      const name = await screen.findByTestId("variable-name-input");
      expect(name).toHaveAttribute("data-badge", "true");

      await user.click(screen.getByTestId("mapping-input-input"));
      await user.click(await screen.findByText("Output"));

      await openTab("Query");
      expect(statementBox().value).toContain("CapturedOutput AS input");
    });

    /** @scenario "A variable is renamed in the Variables tab" */
    it("renames its alias in the statement", async () => {
      await user.click(await screen.findByTestId("variable-name-input"));
      const input = screen.getByTestId("variable-name-input-input");
      await user.clear(input);
      await user.type(input, "question{Enter}");

      await openTab("Query");
      expect(statementBox().value).toContain("CapturedInput AS question");
    });

    /** @scenario "A variable name that cannot be an alias is refused where it is typed" */
    it("says why and keeps the old name", async () => {
      await user.click(await screen.findByTestId("variable-name-input"));
      const input = screen.getByTestId("variable-name-input-input");
      await user.clear(input);
      await user.type(input, "1st{Enter}");

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "A variable name starts with a letter or an underscore",
      );
      await openTab("Query");
      expect(statementBox().value).toContain("CapturedInput AS input");
    });
  });
});

describe("given the project runs the micro-batch and has an evaluation Task resolved", () => {
  beforeEach(() => {
    state.projectMonitors = [{ id: "monitor_task", name: "Task resolved", matchPlan: null }];
  });

  async function addAfterTaskResolved(answer: { op: string; value?: string }) {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByTestId("plain-add-condition"));
    const form = await screen.findByTestId("condition-form");
    await user.selectOptions(within(form).getByLabelText("Field"), "evaluation");
    await user.selectOptions(within(form).getByLabelText("Evaluation"), "monitor_task");
    await user.selectOptions(within(form).getByLabelText("Operator"), answer.op);
    if (answer.value) await user.type(within(form).getByLabelText("Value"), answer.value);
    await user.click(within(form).getByRole("button", { name: "Done" }));
  }

  /** @scenario "The editor offers another evaluation as a condition and prints it into the query" */
  it("prints the condition on Task resolved's label and names it in the sentence", async () => {
    renderEditor({ editorEnabled: true });

    await addAfterTaskResolved({ op: "=", value: "unresolved" });

    expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
      "Task resolved is unresolved",
    );
    await openTab("Query");
    expect(statementBox().value).toContain(
      "AND TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Label = 'unresolved')",
    );
  });

  /** @scenario "A pass or fail answer prints as the verdict" */
  it("prints a failed answer as Passed = 0", async () => {
    renderEditor({ editorEnabled: true });

    await addAfterTaskResolved({ op: "failed" });

    expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
      "Task resolved failed",
    );
    await openTab("Query");
    expect(statementBox().value).toContain("EvaluatorId = 'monitor_task' AND Passed = 0)");
  });

  /** @scenario "A query that runs after another evaluation says when it runs and what the judge can read" */
  it("says it runs when Task resolved lands and names the upstream variables", async () => {
    renderEditor({ editorEnabled: true });

    await addAfterTaskResolved({ op: "=", value: "unresolved" });

    expect(within(sentence()).getByTestId("plain-condition-1")).toHaveTextContent(
      "Task resolved is unresolved",
    );
    expect(screen.queryByTestId("what-upstream")).not.toBeInTheDocument();
    await openTab("Variables");
    expect(await screen.findByTestId("variables-upstream")).toHaveTextContent("From Task resolved");
    expect(screen.getByTestId("variable-name-upstream_result")).toBeInTheDocument();
    expect(screen.getByTestId("variable-name-upstream_details")).toBeInTheDocument();
  });
});

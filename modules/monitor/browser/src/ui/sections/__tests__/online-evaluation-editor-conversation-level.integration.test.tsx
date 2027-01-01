/**
 * @vitest-environment jsdom
 *
 * The conversation level in the editor: the level settings, the statement over conversations,
 * the end rule controls, Save and the edit screen, over a describe that answers as the server.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";

type PlanInput = Parameters<typeof deriveMonitorMatchPlan>[0];
type DescribeInput = {
  level: "trace" | "thread" | "conversation" | "batch";
  query: string;
  endRule?: { alsoEndsWhen: string | null } | null;
};

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  saved: undefined as unknown,
  preview: undefined as unknown,
  tested: undefined as unknown,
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
      message: `Select ${column} as its own column: each run finds its conversation by it.`,
    }));
}

/** Describe as the server answers: the view each level reads, the end condition, the plan. */
function describeStatement({ level, query, endRule }: DescribeInput) {
  const isConversation = level === "conversation" || level === "thread";
  const [select = "", rest = ""] = query.split(/\sFROM\s+/i);
  const view = /^(\w+)/.exec(rest)?.[1];
  if (isConversation && view !== "conversations") {
    return {
      valid: false as const,
      issues: [
        {
          field: "query" as const,
          code: "query_view_unsupported",
          message: "A conversation-level online evaluation reads FROM conversations.",
        },
      ],
    };
  }
  if (level === "trace" && view === "conversations") {
    return {
      valid: false as const,
      issues: [
        {
          field: "query" as const,
          code: "query_view_unsupported",
          message: "A trace-level online evaluation reads FROM traces.",
        },
      ],
    };
  }
  const issues = isConversation
    ? missingIdIssues({ select, columns: ["TraceId", "ConversationId"] })
    : [];
  if (issues.length > 0) return { valid: false as const, issues };
  if (endRule?.alsoEndsWhen?.includes("Bogus")) {
    return {
      valid: false as const,
      issues: [
        {
          field: "endRule" as const,
          code: "query_unknown_column",
          message: "Unknown column Bogus.",
        },
      ],
    };
  }
  const where = /\sWHERE\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim();
  const conditions = (where ? where.split(/\s+AND\s+/i) : []).map((text) => ({
    text,
    expression: { kind: "column" as const, name: text },
  }));
  return {
    valid: true as const,
    matchPlan: deriveMonitorMatchPlan({
      level: isConversation ? "conversation" : "trace",
      conditions,
      selections: selectionsOf(select),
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
            estimateOnlineEvaluationCost: { useQuery: () => answered(undefined) },
            testEvaluator: { useMutation: () => ({}) },
            generateOnlineEvaluationSampleRows: { useMutation: () => ({}) },
            testOnlineEvaluation: mutation(
              "evaluations.testOnlineEvaluation",
              () => store.tested ?? {},
            ),
            previewOnlineEvaluationTest: {
              useQuery: (input: Record<string, unknown>, options: { enabled: boolean }) => {
                if (options.enabled) store.writes.push({ procedure: "preview", input });
                const preview =
                  typeof store.preview === "function"
                    ? (store.preview(input.query) as unknown)
                    : store.preview;
                return answered(options.enabled ? preview : undefined);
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

const CONVERSATION_STATEMENT =
  "SELECT TraceId,\n  ConversationId,\n  conversation(ConversationId) AS conversation\nFROM conversations";

/** A query over conversations whose judge reads their last output under a trace's own name. */
const OUTPUT_OVER_CONVERSATIONS =
  "SELECT TraceId, ConversationId, LastOutput AS output FROM conversations -- all";

/** The statement a new evaluation gets: its live application's conversations. */
const NEW_CONVERSATION_STATEMENT = `${CONVERSATION_STATEMENT}\nWHERE ${applicationTrafficConditionOf("conversation")}`;

const SAVED_END_RULE = {
  onEndedAttribute: false,
  alsoEndsWhen: "Attributes['metadata.status'] = 'closed'",
  quietMinutes: 45,
};

const SAVED_JUDGE = {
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
};

function savedMonitor(overrides: Record<string, unknown> = {}) {
  return {
    id: "monitor_1",
    name: "Resolved",
    checkType: "langevals/llm_boolean",
    query: CONVERSATION_STATEMENT,
    endRule: SAVED_END_RULE,
    level: "thread",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_saved",
    evaluator: SAVED_JUDGE,
    preconditions: [],
    mappings: { mapping: {}, expansions: [] },
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    ...overrides,
  };
}

beforeEach(() => {
  store.writes = [];
  store.saved = undefined;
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

/** Picks a level on the Variables tab's Level row. */
async function pickLevel(label: string) {
  await openTab("Variables");
  await user().click(within(screen.getByTestId("level-picker")).getByText(label));
}

function wrote(procedure: string) {
  return store.writes.filter((write) => write.procedure === procedure).map((write) => write.input);
}

async function nameAndSave() {
  fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Resolved" } });
  await user().click(screen.getByTestId("engine-llm_judge"));
  await user().click(screen.getByTestId("save-evaluation"));
  await pause();
}

describe("given a new online evaluation", () => {
  /** @scenario "The level settings offer Conversation" */
  it("offers Trace and Conversation in the level token, and Conversation shows when it ends", async () => {
    renderNew();
    await user().click(screen.getByTestId("plain-level"));
    const settings = await screen.findByTestId("level-settings");
    const item = (label: string) => within(settings).getByText(label).closest("label");
    expect(item("Trace")).not.toHaveAttribute("data-disabled");
    expect(item("Conversation")).not.toHaveAttribute("data-disabled");

    await user().click(within(settings).getByText("Conversation"));
    expect(within(settings).getByTestId("end-rule")).toBeInTheDocument();
  });

  /** @scenario "The end settings say they are all about when a conversation ends" */
  it("titles the end settings and lists the ways to end", async () => {
    renderNew();
    await user().click(screen.getByTestId("plain-level"));
    const settings = await screen.findByTestId("level-settings");
    await user().click(within(settings).getByText("Conversation"));
    expect(within(settings).getByText("When a conversation ends")).toBeInTheDocument();
    expect(within(settings).getByLabelText("Ends when a trace marks it ended")).toBeInTheDocument();
    expect(within(settings).getByLabelText("Ends after quiet minutes")).toBeInTheDocument();
    const quiet = within(settings).getByTestId("end-rule-quiet");
    const wasQuiet = quiet.getAttribute("data-state");
    await user().click(within(settings).getByTestId("end-rule-quiet-label"));
    expect(quiet.getAttribute("data-state")).not.toBe(wasQuiet);
  });

  /** @scenario "Picking Conversation rewrites the statement over conversations" */
  it("reads the conversation from conversations, and Trace brings its statement back", async () => {
    renderNew();
    await openTab("Query");
    const traceStatement = (screen.getByTestId("query-statement") as HTMLTextAreaElement).value;
    await pickLevel("Conversation");
    await openTab("Simple");
    expect(screen.getByTestId("plain-words-sentence")).toHaveTextContent(
      "Every ended conversation from your live application, not tests or simulations, the judge reads the conversation.",
    );
    await openTab("Query");
    expect((screen.getByTestId("query-statement") as HTMLTextAreaElement).value).toBe(
      NEW_CONVERSATION_STATEMENT,
    );

    await pickLevel("Trace");
    await openTab("Query");
    expect((screen.getByTestId("query-statement") as HTMLTextAreaElement).value).toBe(
      traceStatement,
    );
  });

  /** @scenario "A new conversation-level evaluation ends on the attribute or after 30 quiet minutes" */
  it("shows Ends when with the attribute and 30 quiet minutes on", async () => {
    renderNew();
    await pickLevel("Conversation");
    const endRule = screen.getByTestId("end-rule");
    expect(screen.getByTestId("end-rule-attribute")).toHaveAttribute("data-state", "checked");
    expect(screen.getByTestId("end-rule-quiet")).toHaveAttribute("data-state", "checked");
    expect(screen.getByTestId("end-rule-quiet-minutes")).toHaveValue("30");
    expect(within(endRule).getByTestId("end-rule-add-condition")).toBeInTheDocument();
    expect(screen.getByText("Ends when")).toBeInTheDocument();
  });

  /** @scenario "Unticking every way to end shows an issue and Save writes nothing" */
  it("asks for a way to end and writes nothing", async () => {
    renderNew();
    await pickLevel("Conversation");
    await user().click(screen.getByTestId("end-rule-attribute"));
    await user().click(screen.getByTestId("end-rule-quiet"));
    expect(screen.getByTestId("end-rule-issue")).toHaveTextContent(
      "Pick at least one way for a conversation to end.",
    );
    await pause();
    await nameAndSave();
    expect(wrote("monitors.create")).toEqual([]);
    expect(wrote("evaluators.create")).toEqual([]);
  });

  /** @scenario "An end rule issue shows beside the closed level token" */
  it("marks the closed level token and shows the quiet minutes issue beside it", async () => {
    renderNew();
    await user().click(screen.getByTestId("plain-level"));
    const settings = await screen.findByTestId("level-settings");
    await user().click(within(settings).getByText("Conversation"));
    fireEvent.change(within(settings).getByTestId("end-rule-quiet-minutes"), {
      target: { value: "0" },
    });
    await user().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("level-settings")).toBeNull());
    await pause();
    await nameAndSave();

    expect(wrote("monitors.create")).toEqual([]);
    expect(screen.getByTestId("plain-level")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("plain-level-issue")).toHaveTextContent(
      "Write whole minutes, from 1 to 10,080 (one week).",
    );

    await user().click(screen.getByTestId("plain-level"));
    expect(await screen.findByTestId("end-rule-quiet-issue")).toHaveTextContent(
      "Write whole minutes, from 1 to 10,080 (one week).",
    );
    expect(screen.queryByTestId("plain-level-issue")).toBeNull();
  });

  /** @scenario "An Also ends when condition the server refuses shows on that control" */
  it("shows the server's message under Also ends when", async () => {
    renderNew();
    await pickLevel("Conversation");
    await user().click(screen.getByTestId("end-rule-add-condition"));
    const form = await screen.findByTestId("condition-form");
    await user().selectOptions(within(form).getByLabelText("Field"), "custom");
    fireEvent.change(within(form).getByLabelText("SQL condition"), {
      target: { value: "Bogus = 1" },
    });
    await user().click(within(form).getByRole("button", { name: "Done" }));
    await pause();
    await waitFor(() =>
      expect(screen.getByTestId("end-rule-condition-issue")).toHaveTextContent(
        "Unknown column Bogus.",
      ),
    );
  });

  /** @scenario "Saving a conversation-level evaluation sends the level, the statement and the end rule" */
  it("writes level conversation, the statement over conversations and the end rule", async () => {
    renderNew();
    await pickLevel("Conversation");
    await user().click(screen.getByTestId("end-rule-add-condition"));
    const form = await screen.findByTestId("condition-form");
    fireEvent.change(within(form).getByLabelText("Metadata key"), { target: { value: "status" } });
    fireEvent.change(within(form).getByLabelText("Value"), { target: { value: "closed" } });
    await user().click(within(form).getByRole("button", { name: "Done" }));
    expect(screen.getByTestId("end-rule-condition")).toHaveTextContent("Metadata status = closed");
    await pause();
    await nameAndSave();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({
      level: "conversation",
      query: NEW_CONVERSATION_STATEMENT,
      endRule: {
        onEndedAttribute: true,
        alsoEndsWhen: "Attributes['metadata.status'] = 'closed'",
        quietMinutes: 30,
      },
    });
  });

  /** @scenario "Test it previews recent conversations at conversation level" */
  it("previews the conversations statement at conversation level, unblocked", async () => {
    renderNew();
    await pause();
    store.writes = [];
    await pickLevel("Conversation");
    await pause();
    expect(wrote("preview").at(-1)).toMatchObject({
      level: "conversation",
      query: expect.stringContaining("FROM conversations"),
    });
    expect(screen.queryByText(/Save the evaluation to judge ended conversations/)).toBeNull();
  });

  /** @scenario "A conversation evaluation judges the conversations of the picked traces" */
  it("lists the conversations of the picked traces, and says which trace has none", async () => {
    renderNew();
    await pickLevel("Conversation");
    await user().click(await screen.findByTestId("pick-traces"));
    const picker = await screen.findByRole("dialog", { name: "Trace Explorer" });
    await user().click(within(picker).getByText("Use to test the evaluator"));
    await pause();
    expect(screen.getByTestId("picked-traces")).toHaveTextContent("Your conversation");
    expect(wrote("preview").at(-1)).toMatchObject({
      level: "conversation",
      query: expect.stringContaining("WHERE ConversationId IN ('thread_1')"),
      limit: 1,
    });
    expect(screen.getByTestId("picked-traces-left-out")).toHaveTextContent(
      "1 of these traces has no conversation id and is left out.",
    );
  });

  /** @scenario "Test it says when traces carry no conversation id" */
  it("names the missing attribute only when no trace has a conversation id", async () => {
    const listOf = (count: number) => ({
      window: { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" },
      hasMore: false,
      traces: Array.from({ length: count }, () => ({
        traceId: "d4e5f60718293a4b5c6d7e8f7f3a91c2",
        variables: {},
      })),
    });
    let conversationsInProject = 0;
    store.preview = (query: string) => {
      if (!/ AS \w+/.test(query))
        throw new Error("The preview refuses a statement with no variable");
      if (query.includes("FROM traces")) return listOf(1);
      return listOf(query.includes("WHERE") ? 0 : conversationsInProject);
    };
    const view = renderNew();
    await pickLevel("Conversation");
    await pause();
    expect(screen.getByTestId("test-empty")).toHaveTextContent(
      "Your traces have no conversation id. Set gen_ai.conversation.id on your spans.",
    );

    view.unmount();
    conversationsInProject = 1;
    renderNew();
    await pickLevel("Conversation");
    await pause();
    expect(screen.getByTestId("test-empty")).toHaveTextContent(
      "No trace in this window matches the query.",
    );
    store.preview = undefined;
  });

  describe("when Test it lists a conversation of 3 turns", () => {
    const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
    const transcript =
      "# Conversation `qa-run4`\n\n- **Turns:** 3\n\n## Turn 1\n**User:** hi\n**Assistant:** hello";
    beforeEach(() => {
      store.preview = {
        window: { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" },
        hasMore: false,
        traces: [
          {
            traceId: TRACE_ID,
            conversationId: "qa-run4",
            variables: { conversation: transcript },
          },
        ],
      };
      return () => {
        store.preview = undefined;
        store.tested = undefined;
      };
    });

    /** @scenario "A Test it row at conversation level reads its turns and last user message" */
    it("shows its turns and last user message on the trace row", async () => {
      renderNew();
      await pause();
      await pickLevel("Conversation");
      await pause();
      const row = await screen.findByTestId(`trace-list-row-${TRACE_ID}`);
      expect(row).toHaveTextContent("3 turns");
      expect(row).toHaveAttribute("data-opens", "conversation");
      expect(screen.getByTestId(`trace-list-input-${TRACE_ID}`)).toHaveTextContent(/^hi$/);
      expect(row).not.toHaveTextContent("**");
    });

    /** @scenario "Test it judges a listed conversation that has not ended yet" */
    it("judges the listed conversation without sending the end rule", async () => {
      store.saved = savedMonitor();
      store.tested = {
        window: { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" },
        hasMore: false,
        hasLateCosts: false,
        totalCostUsd: 0,
        traces: [
          {
            traceId: TRACE_ID,
            conversationId: "qa-run4",
            variables: { conversation: transcript },
            status: "processed",
            passed: true,
            score: null,
            label: null,
            details: null,
            costUsd: 0,
          },
        ],
      };
      renderEdit();
      await pause();
      await user().click(screen.getByTestId("run-test"));
      expect(await screen.findByTestId("test-verdict")).toHaveTextContent("pass");
      const [sent] = wrote("evaluations.testOnlineEvaluation");
      expect(sent).toMatchObject({ traceIds: [TRACE_ID], conversationIds: ["qa-run4"] });
      expect(JSON.stringify(sent)).not.toContain("endRule");
    });
  });
});

describe("given a saved conversation-level evaluation", () => {
  /** @scenario "A saved conversation-level evaluation opens with its level and end rule" */
  it("shows Conversation and its end rule, and saves the same end rule back", async () => {
    store.saved = savedMonitor();
    renderEdit();
    await pause();
    await openTab("Variables");
    expect(screen.getByTestId("end-rule-attribute")).toHaveAttribute("data-state", "unchecked");
    expect(screen.getByTestId("end-rule-quiet-minutes")).toHaveValue("45");
    expect(screen.getByTestId("end-rule-condition")).toHaveTextContent("Metadata status = closed");

    await user().click(screen.getByTestId("save-evaluation"));
    await pause();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      level: "conversation",
      query: CONVERSATION_STATEMENT,
      endRule: SAVED_END_RULE,
    });
  });

  /** @scenario "Changing the level rewrites the judge question's variables" */
  it("rewrites {{conversation}} in the question to {{input}} and {{output}} on Trace, and back", async () => {
    store.saved = savedMonitor();
    renderEdit();
    await pause();
    expect(screen.getByTestId("judge-prompt")).toHaveValue("Was {{conversation}} resolved?");

    await pickLevel("Trace");
    expect(screen.getByTestId("judge-prompt")).toHaveValue(
      "Was {{input}} and {{output}} resolved?",
    );

    await pickLevel("Conversation");
    await pause();
    expect(screen.getByTestId("judge-prompt")).toHaveValue("Was {{conversation}} resolved?");
  });

  /** @scenario "A question goes back to its own words when its level is picked again" */
  it("gives the member's own question back after a visit to Conversation", async () => {
    renderNew();
    await user().click(screen.getByTestId("engine-llm_judge"));
    const own = "Question: {{input}} / Answer: {{output}}";
    fireEvent.change(await screen.findByTestId("judge-prompt"), { target: { value: own } });

    await pickLevel("Conversation");
    expect(screen.getByTestId("judge-prompt")).toHaveValue(
      "Question: {{conversation}} / Answer: {{conversation}}",
    );
    await pickLevel("Trace");
    await pause();
    expect(screen.getByTestId("judge-prompt")).toHaveValue(own);
  });

  /** Types one character at the end of the prompt, then deletes it. */
  function typeAndUndo() {
    const shown = (screen.getByTestId("judge-prompt") as HTMLTextAreaElement).value;
    for (const value of [`${shown}x`, shown]) {
      fireEvent.change(screen.getByTestId("judge-prompt"), { target: { value } });
    }
  }

  /** @scenario "An edit typed and taken back leaves the question's own words" */
  it("gives the member's own question back after an edit undone at Conversation", async () => {
    renderNew();
    await user().click(screen.getByTestId("engine-llm_judge"));
    const own = "Question: {{input}} / Answer: {{output}}";
    fireEvent.change(await screen.findByTestId("judge-prompt"), { target: { value: own } });

    await pickLevel("Conversation");
    typeAndUndo();
    await pickLevel("Trace");
    await pause();
    expect(screen.getByTestId("judge-prompt")).toHaveValue(own);
  });

  describe("given a trace-level query and question that Simple cannot show in full", () => {
    beforeEach(() => {
      const settings = { model: "openai/gpt-5", prompt: "Is {{output}} polite?" };
      store.saved = savedMonitor({
        level: "trace",
        endRule: null,
        query: "SELECT TraceId, CapturedOutput AS output\nFROM traces -- all traffic",
        evaluator: { ...SAVED_JUDGE, config: { ...SAVED_JUDGE.config, settings } },
      });
    });

    async function writeByHand(statement = `${CONVERSATION_STATEMENT} -- all of them`) {
      await openTab("Query");
      fireEvent.change(screen.getByTestId("query-statement"), { target: { value: statement } });
      await pause();
    }

    /** @scenario "The judge question follows a query written by hand for the new level" */
    it("keeps the question until a query over conversations is accepted", async () => {
      renderEdit();
      await pause();
      await pickLevel("Conversation");
      await pause();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");

      await writeByHand();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{conversation}} polite?");
    });

    /** @scenario "The judge question follows a query written by hand for the new level" */
    it("moves the question for a query the trace level had refused", async () => {
      renderEdit();
      await pause();
      await writeByHand();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");

      await pickLevel("Conversation");
      await pause();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{conversation}} polite?");
    });

    /** @scenario "A question whose variables the new query selects stays as written" */
    it("keeps the question while the query over conversations still selects output", async () => {
      renderEdit();
      await pause();
      await pickLevel("Conversation");
      await writeByHand(OUTPUT_OVER_CONVERSATIONS);
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");

      await writeByHand();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{conversation}} polite?");
    });

    /** @scenario "Going back to a query the level had refused brings its question back" */
    it("gives the question back with the query Conversation had refused", async () => {
      renderEdit();
      await pause();
      await openTab("Query");
      const first = (screen.getByTestId("query-statement") as HTMLTextAreaElement).value;
      await pickLevel("Conversation");
      await pause();
      await writeByHand();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{conversation}} polite?");

      await writeByHand(first);
      expect(
        screen.getByText("A conversation-level online evaluation reads FROM conversations."),
      ).toBeInTheDocument();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{conversation}} polite?");

      await pickLevel("Trace");
      await pause();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");
    });

    /** @scenario "Putting a variable back in the query brings the question's own words back" */
    it("gives the first question back after two queries over conversations", async () => {
      renderEdit();
      await pause();
      await openTab("Query");
      const first = (screen.getByTestId("query-statement") as HTMLTextAreaElement).value;
      await pickLevel("Conversation");
      await writeByHand(OUTPUT_OVER_CONVERSATIONS);
      await writeByHand();
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{conversation}} polite?");

      await pickLevel("Trace");
      await writeByHand(first);
      expect(screen.getByTestId("judge-prompt")).toHaveValue("Is {{output}} polite?");

      await user().click(screen.getByTestId("save-evaluation"));
      await pause();
      await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
      expect(wrote("evaluators.update")).toEqual([]);
    });
  });

  /** @scenario "Putting a variable back in the query brings the question's own words back" */
  it("gives the question back when the variable it lost is selected again", async () => {
    const both = `SELECT TraceId, ConversationId, LastOutput AS output, conversation(ConversationId) AS conversation
FROM conversations`;
    const prompt = "Compare {{output}} with {{conversation}}.";
    const settings = { model: "openai/gpt-5", prompt };
    store.saved = savedMonitor({
      query: both,
      evaluator: { ...SAVED_JUDGE, config: { ...SAVED_JUDGE.config, settings } },
    });
    renderEdit();
    await pause();
    await openTab("Query");
    const write = async (statement: string) => {
      fireEvent.change(screen.getByTestId("query-statement"), { target: { value: statement } });
      await pause();
    };
    await write(CONVERSATION_STATEMENT);
    expect(screen.getByTestId("judge-prompt")).toHaveValue(
      "Compare {{conversation}} with {{conversation}}.",
    );
    typeAndUndo();
    await write(both);
    expect(screen.getByTestId("judge-prompt")).toHaveValue(prompt);
  });

  /** @scenario "A statement over traces at conversation level shows the server's refusal" */
  it("shows that a conversation-level evaluation reads FROM conversations", async () => {
    store.saved = savedMonitor({ query: "SELECT TraceId, ConversationId FROM traces" });
    renderEdit();
    await pause();
    await openTab("Query");
    expect(
      await screen.findByText("A conversation-level online evaluation reads FROM conversations."),
    ).toBeInTheDocument();
  });
});

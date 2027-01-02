/**
 * @vitest-environment jsdom
 * Edit with Langy in the editor, over a describe that answers as the server.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import {
  APPLICATION_TRAFFIC_WORDS,
  applicationTrafficConditionOf,
} from "@langwatch/evaluator-contract";
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { releaseAnswers, useRewriteDouble } from "./rewrite-query.fixture.ts";

type PlanInput = Parameters<typeof deriveMonitorMatchPlan>[0];
type DescribeInput = { level: "trace" | "thread" | "conversation" | "batch"; query: string };

const store = vi.hoisted(() => ({
  writes: [] as { procedure: string; input: Record<string, unknown> }[],
  /** What Langy answers; held back while `held` is a list, until a test releases it. */
  answer: undefined as unknown,
  held: undefined as (() => void)[] | undefined,
  estimate: undefined as unknown,
  isCounting: false,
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
/** Describe as the server answers a statement it accepts. */
function describeStatement({ level, query }: DescribeInput) {
  const [select = "", rest = ""] = query.split(/\sFROM\s+/i);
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

vi.mock("../../../behavior/monitor-api.ts", () => {
  const invalidate = { invalidate: () => Promise.resolve() };
  const mutation = (procedure: string, answer: unknown) => ({
    useMutation: () => ({
      mutateAsync: async (input: Record<string, unknown>) => {
        store.writes.push({ procedure, input });
        return answer;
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
            describeQuery: {
              useQuery: (input: DescribeInput, options: { enabled: boolean }) =>
                answered(options.enabled ? describeStatement(input) : undefined),
            },
            getPiiCheckTerms: { useQuery: () => ({ data: undefined, isError: false }) },
            rewriteQuery: { useMutation: () => useRewriteDouble(store) },
            create: mutation("monitors.create", { id: "monitor_new" }),
            update: mutation("monitors.update", {}),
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
            create: mutation("evaluators.create", { id: "evaluator_1" }),
            checkUpdate: mutation("evaluators.checkUpdate", {}),
            update: mutation("evaluators.update", {}),
            assignLabel: mutation("evaluators.assignLabel", {}),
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
              useQuery: () => ({ ...answered(store.estimate), isFetching: store.isCounting }),
            },
            testEvaluator: { useMutation: () => ({}) },
            generateOnlineEvaluationSampleRows: { useMutation: () => ({}) },
            testOnlineEvaluation: mutation("evaluations.testOnlineEvaluation", {}),
            previewOnlineEvaluationTest: { useQuery: () => answered(undefined) },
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
        traces: {
          getFieldNames: {
            useQuery: () =>
              answered({ spanNames: [{ key: "search" }], metadataKeys: [{ key: "plan" }] }),
          },
        } as never,
      },
      "monitorApi",
    ),
  };
});

const START = [
  "SELECT TraceId,",
  "  CapturedInput AS input,",
  "  CapturedOutput AS output",
  "FROM traces",
  `WHERE ${applicationTrafficConditionOf("trace")}`,
].join("\n");
const REWRITTEN = `${START}\n  AND TotalCost > 1`;
/** A condition the sentence has no words for. */
const BEYOND = `${START}\n  AND length(CapturedInput) > 100`;

/** A statement that says more than the words can show, which closes Simple. */
const GROUPED = `${START.split("\nWHERE")[0]}\nGROUP BY TraceId`;

/** An estimate whose matches come to `perDay` a day. */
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

beforeEach(() => {
  store.writes = [];
  store.answer = { outcome: "rewritten", query: REWRITTEN };
  store.held = undefined;
  store.estimate = undefined;
  store.isCounting = false;
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

function renderNew({ canManage = true }: { canManage?: boolean } = {}) {
  const grants = ["evaluations:view", "evaluations:create", "analytics:view", "cost:view"];
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({
      grants: new Set([...grants, ...(canManage ? ["evaluations:manage"] : [])]),
      editorEnabled: true,
    }),
  );
}

async function openTab(name: string) {
  await user().click(screen.getByText(name, { selector: "span" }));
}

function statementBox() {
  return screen.getByTestId<HTMLTextAreaElement>("query-statement");
}

async function ask(request = "only the ones that cost more than 1 dollar") {
  await openTab("Query");
  await user().click(screen.getByTestId("edit-with-langy"));
  await user().type(screen.getByTestId("langy-request"), request);
  await user().click(screen.getByTestId("langy-ask"));
}

function asked() {
  return store.writes
    .filter(({ procedure }) => procedure === "monitors.rewriteQuery")
    .map(({ input }) => input);
}

const release = () => releaseAnswers(store);

function litLines() {
  const lines = document.querySelectorAll('[data-code-line][data-tone="purple"]');
  return [...lines].map((line) => line.textContent);
}

describe("given a new online evaluation", () => {
  /** @scenario "Edit with Langy shows only on the Query tab" */
  it("shows Edit with Langy in Query, not in Simple or Variables", async () => {
    renderNew();
    for (const tab of ["Simple", "Variables"]) {
      await openTab(tab);
      expect(screen.queryByTestId("edit-with-langy")).toBeNull();
    }
    await openTab("Query");
    expect(screen.getByTestId("edit-with-langy")).toBeInTheDocument();
  });

  describe("when Langy answers a statement the check accepts", () => {
    /** @scenario "Asking Langy lights the condition it added" */
    it("says the new condition, lit, with Keep and Undo in place of the request", async () => {
      renderNew();
      await ask();
      expect(await screen.findByTestId("langy-keep")).toHaveFocus();
      await openTab("Simple");

      const added = await screen.findByTestId("plain-condition-1");
      expect(added).toHaveTextContent("$1");
      expect(added).toHaveAttribute("data-lit");
      expect(screen.queryByTestId("langy-removed")).toBeNull();
      expect(screen.getByTestId("plain-condition-0")).not.toHaveAttribute("data-lit");
      expect(screen.getByTestId("langy-keep")).toBeInTheDocument();
      expect(screen.getByTestId("langy-undo")).toBeInTheDocument();
      expect(screen.queryByTestId("langy-request")).toBeNull();
      expect(asked()).toEqual([
        {
          projectId: "proj-1",
          level: "trace",
          query: START,
          request: "only the ones that cost more than 1 dollar",
          spanNames: ["search"],
          metadataKeys: ["plan"],
        },
      ]);
    });

    /** @scenario "The query tab lights the lines Langy changed" */
    it("lights the added line in the Query tab, and only that one", async () => {
      renderNew();
      await openTab("Query");
      await ask();

      await waitFor(() => expect(statementBox()).toHaveValue(REWRITTEN));
      expect(litLines()).toEqual(["  AND TotalCost > 1"]);
    });

    /** @scenario "Keep leaves the statement as Langy wrote it" */
    it("keeps the statement with nothing lit, and saves it", async () => {
      renderNew();
      await openTab("Query");
      await ask();
      await user().click(await screen.findByTestId("langy-keep"));

      expect(litLines()).toEqual([]);
      expect(screen.getByTestId("edit-with-langy")).toHaveFocus();
      expect(statementBox()).toHaveValue(REWRITTEN);

      fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Costly" } });
      await user().click(screen.getByTestId("engine-llm_judge"));
      await user().click(screen.getByTestId("save-evaluation"));
      await waitFor(() =>
        expect(store.writes.find(({ procedure }) => procedure === "monitors.create")).toMatchObject(
          { input: { query: REWRITTEN } },
        ),
      );
    });

    /** @scenario "Undo brings back the statement" */
    it("brings back the member's statement, and opens Simple a statement closed", async () => {
      store.answer = { outcome: "rewritten", query: GROUPED };
      renderNew();
      await ask();
      await waitFor(() => expect(statementBox()).toHaveValue(GROUPED));
      await waitFor(() => expect(screen.getByRole("radio", { name: "Simple" })).toBeDisabled());

      await user().click(screen.getByTestId("langy-undo"));

      expect(statementBox()).toHaveValue(START);
      await waitFor(() => expect(screen.getByRole("radio", { name: "Simple" })).toBeEnabled());
      expect(screen.getByTestId("edit-with-langy")).toHaveFocus();
    });

    /** @scenario "Typing over Langy's statement keeps it" */
    it("drops Keep and Undo once the member edits the statement", async () => {
      renderNew();
      await openTab("Query");
      await ask();
      await screen.findByTestId("langy-changed");

      fireEvent.change(statementBox(), { target: { value: `${REWRITTEN}0` } });

      expect(screen.queryByTestId("langy-changed")).toBeNull();
      expect(litLines()).toEqual([]);
      expect(statementBox()).toHaveValue(`${REWRITTEN}0`);
      expect(screen.getByTestId("edit-with-langy")).not.toHaveFocus();
    });

    /** @scenario "Typing over Langy's statement keeps it" */
    it("does not bring Keep and Undo back when the member types the same text again", async () => {
      renderNew();
      await openTab("Query");
      await ask();
      await screen.findByTestId("langy-changed");

      fireEvent.change(statementBox(), { target: { value: `${REWRITTEN}0` } });
      fireEvent.change(statementBox(), { target: { value: REWRITTEN } });

      expect(statementBox()).toHaveValue(REWRITTEN);
      expect(screen.queryByTestId("langy-changed")).toBeNull();
      expect(litLines()).toEqual([]);
    });

    /** @scenario "Typing over Langy's statement keeps it" */
    it("stays on the Query tab Langy's statement opened", async () => {
      store.answer = { outcome: "rewritten", query: BEYOND };
      renderNew();
      await ask();
      await waitFor(() => expect(statementBox()).toHaveValue(BEYOND));

      fireEvent.change(statementBox(), { target: { value: `${BEYOND}0` } });

      expect(statementBox()).toHaveValue(`${BEYOND}0`);
      expect(screen.queryByTestId("langy-changed")).toBeNull();
    });

    /** @scenario "A condition Langy only took out is named under the query" */
    it("names the removed condition", async () => {
      store.answer = { outcome: "rewritten", query: START.split("\nWHERE")[0] };
      renderNew();
      await ask();

      expect(await screen.findByTestId("langy-removed")).toHaveTextContent(
        `Removed: ${APPLICATION_TRAFFIC_WORDS}`,
      );
      await user().click(screen.getByTestId("langy-undo"));
      expect(screen.queryByTestId("langy-removed")).toBeNull();
    });

    /** @scenario "How many match shows beside Keep and Undo" */
    it("says how many traces a day match, and that it counts until then", async () => {
      store.estimate = estimateMatching(120);
      renderNew();
      await ask();

      const row = await screen.findByTestId("langy-changed");
      expect(row).toHaveTextContent("Counting traces");
      await waitFor(() => expect(row).toHaveTextContent("120 traces a day match"), {
        timeout: 5000,
      });
    });
  });

  describe("when Langy's answer cannot be applied", () => {
    /** @scenario "A statement that fails the check is not applied and says why" */
    it("keeps the member's statement and shows the check's reason", async () => {
      store.answer = {
        outcome: "refused",
        issues: [{ field: "query", code: "query_unknown_column", message: "Unknown column Cost." }],
      };
      renderNew();
      await openTab("Query");
      await ask();

      expect(await screen.findByTestId("langy-refused")).toHaveTextContent("Unknown column Cost.");
      expect(statementBox()).toHaveValue(START);
      expect(screen.getByTestId("langy-request")).toHaveValue(
        "only the ones that cost more than 1 dollar",
      );
      await user().type(screen.getByTestId("langy-request"), "s");
      expect(screen.queryByTestId("langy-refused")).toBeNull();
    });

    /** @scenario "A request that changes nothing says so" */
    it.each([
      ["already_asked", "It already asks for that."],
      ["not_possible", "A query cannot ask for that."],
    ])("says why nothing changed: %s", async (reason, words) => {
      store.answer = { outcome: "unchanged", reason };
      renderNew();
      await ask();

      expect(await screen.findByTestId("langy-unchanged")).toHaveTextContent(words);
      expect(screen.getByTestId("langy-request")).toBeInTheDocument();
      expect(screen.queryByTestId("langy-changed")).toBeNull();
    });

    /** @scenario "A failed ask shows the error and can be asked again" */
    it("offers Try again when the model is down", async () => {
      store.answer = {
        error: {
          code: "ai_call_failed",
          httpStatus: 400,
          retryable: true,
          meta: { featureKey: "monitor.rewrite_query", featureDisplayName: "Edit with Langy" },
        },
      };
      renderNew();
      await ask();
      await user().click(await screen.findByRole("button", { name: "Try again" }));

      expect(asked()).toHaveLength(2);
      expect(screen.getByTestId("langy-request")).toBeInTheDocument();
    });

    /** @scenario "A failed ask shows the error and can be asked again" */
    it("offers no Try again to a project with no model", async () => {
      store.answer = {
        error: {
          code: "model_not_configured",
          httpStatus: 400,
          retryable: false,
          meta: { featureKey: "monitor.rewrite_query", featureDisplayName: "Edit with Langy" },
        },
      };
      renderNew();
      await ask();

      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });

    /** @scenario "An answer for a statement that changed meanwhile is not applied" */
    it("keeps an edit made while Langy was reading", async () => {
      store.held = [];
      renderNew();
      await openTab("Query");
      await ask();
      const typed = `${START}\n  AND TotalCost > 9`;
      fireEvent.change(statementBox(), { target: { value: typed } });
      await release();

      expect(statementBox()).toHaveValue(typed);
      expect(screen.getByTestId("langy-unchanged")).toHaveTextContent("Ask again.");
    });

    /** @scenario "An answer does not take the keyboard from another field" */
    it("shows Keep and Undo and leaves the focus in the field the member types in", async () => {
      store.held = [];
      renderNew();
      await ask();
      const name = screen.getByTestId("evaluation-name");
      await user().type(name, "Costly");
      await release();

      expect(await screen.findByTestId("langy-keep")).not.toHaveFocus();
      expect(name).toHaveFocus();
      await user().keyboard(" ones");
      expect(name).toHaveValue("Costly ones");
      expect(screen.getByTestId("langy-changed")).toBeInTheDocument();
    });

    /** @scenario "Closing the request drops the answer" */
    it("leaves the statement alone when the request was closed", async () => {
      store.held = [];
      renderNew();
      await openTab("Query");
      await ask();
      await user().click(screen.getByRole("button", { name: "Close Edit with Langy" }));
      await release();

      expect(statementBox()).toHaveValue(START);
      expect(screen.getByTestId("edit-with-langy")).toHaveFocus();
    });
  });

  /** @scenario "A batch sends the statement bounded by its window" */
  it("sends a batch's bounded statement and its schedule", async () => {
    renderNew();
    await openTab("Variables");
    await user().click(within(screen.getByTestId("level-picker")).getByText("Batch"));
    await ask();

    const [input] = asked();
    expect(input).toMatchObject({ level: "batch", schedule: { cron: expect.any(String) } });
    expect(input?.query).toContain("{dashboard_context_period_start:DateTime64(3)}");
  });

  describe("when the prompt reads what the query does not select", () => {
    async function readInPrompt(prompt: string) {
      await user().click(screen.getByTestId("engine-llm_judge"));
      fireEvent.change(await screen.findByTestId("judge-prompt"), { target: { value: prompt } });
    }

    /** @scenario "The names a prompt reads and the query lacks are added with one press" */
    it("selects both from a conversation's usual fields", async () => {
      renderNew();
      await openTab("Variables");
      await user().click(within(screen.getByTestId("level-picker")).getByText("Conversation"));
      await readInPrompt("Asked: {{input}}. Said: {{output}}.");

      await user().click(screen.getByRole("button", { name: "Add input and output" }));

      expect(screen.queryByTestId("fix-missing-variables")).toBeNull();
      await openTab("Query");
      expect(statementBox().value).toContain("first_user_message(ConversationId) AS input");
      expect(statementBox().value).toContain("llm_readable_trace(TraceId, 8000) AS output");
    });

    /** @scenario "A name with no usual field is handed to Langy" */
    it("opens the Query tab with the request written for Langy", async () => {
      renderNew();
      await readInPrompt("Does {{output}} follow {{refund_policy}}?");

      await user().click(screen.getByRole("button", { name: "Fix with Langy" }));

      expect(screen.getByTestId("langy-request")).toHaveValue(
        "Also select refund_policy as a variable",
      );
      expect(statementBox()).toBeInTheDocument();
    });

    /** @scenario "A judge that nothing reaches is given its usual variables with one press" */
    it("gives back the usual variables to a query that selects none", async () => {
      renderNew();
      await openTab("Query");
      fireEvent.change(statementBox(), { target: { value: "SELECT TraceId FROM traces" } });
      await user().click(screen.getByTestId("engine-llm_judge"));

      await screen.findByTestId("nothing-read");
      await user().click(await screen.findByTestId("query-fix"));

      expect(screen.queryByTestId("nothing-read")).toBeNull();
      expect(statementBox().value).toContain("CapturedInput AS input");
      expect(statementBox().value).toContain("CapturedOutput AS output");
    });
  });

  /** @scenario "Edit with Langy shows only to a member who may manage evaluations" */
  it("shows no Edit with Langy to a member who may not manage evaluations", () => {
    renderNew({ canManage: false });

    expect(screen.getByTestId("what-to-evaluate")).toBeInTheDocument();
    expect(screen.queryByTestId("edit-with-langy")).toBeNull();
  });
});

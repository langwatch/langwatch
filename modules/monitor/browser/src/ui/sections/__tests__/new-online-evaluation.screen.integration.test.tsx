/**
 * @vitest-environment jsdom
 *
 * The online evaluation editor's What to evaluate section and the cost strip under it, over a
 * describe that parses the statements these tests write.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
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

const state = vi.hoisted(() => ({
  describeFails: false,
  refuses: undefined as string | undefined,
  estimate: undefined as unknown,
  estimateFails: false,
  described: [] as string[],
  estimated: [] as string[],
}));

function kindOf(text: string): string {
  if (text.startsWith("Attributes[")) return "attribute";
  if (text.startsWith("positionCaseInsensitive")) return "text_contains";
  return "custom";
}

/** What describe answers for the statements these tests write: AND conjuncts and aliases. */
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
  const [select = "", where] = query.split(/\nWHERE\s+|\sWHERE\s+/);
  const conditions = (where ?? "")
    .split(/\s+AND\s+/)
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text) => ({
      text,
      kind: kindOf(text),
      reads: [],
      runsOn: "arriving_trace",
      dependsOn: null,
      filter: null,
    }));
  const variables = [...select.matchAll(/([\w(), ]+?)\s+AS\s+(\w+)/g)].map((match) => ({
    name: match[2] ?? "",
    appFunction: null,
    text: `${(match[1] ?? "")
      .replace(/^SELECT\s+/, "")
      .replace(/^TraceId,\s*/, "")
      .trim()} AS ${match[2]}`,
    source: null,
  }));
  return {
    valid: true as const,
    matchPlan: {
      version: 2,
      mode: "streaming",
      conditions,
      end: null,
      reads: [],
      dependsOn: [],
      variables,
    },
  };
}

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: {
    monitors: {
      describeQuery: {
        useQuery: (input: { query: string }, options: { enabled: boolean }) => {
          if (!options.enabled)
            return { data: undefined, isFetching: false, isError: false, refetch: () => {} };
          if (state.described.at(-1) !== input.query) state.described.push(input.query);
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
    evaluations: {
      estimateOnlineEvaluationCost: {
        useQuery: (input: { query: string }, options: { enabled: boolean }) => {
          if (!options.enabled) return { data: undefined, isFetching: false, isError: false };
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
  state.estimate = ESTIMATE;
  state.estimateFails = false;
  state.described = [];
  state.estimated = [];
});

function renderEditor() {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ editorEnabled: true }),
  );
}

const sentence = () => screen.getByTestId("plain-words-sentence");
const statementBox = () => screen.getByTestId("query-statement") as HTMLTextAreaElement;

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

describe("given a project with the editor on", () => {
  describe("when the editor opens", () => {
    /** @scenario "A new evaluation starts from a statement that reads the input and the output" */
    it("reads the input and the output in Plain words and holds the same statement in Query", async () => {
      renderEditor();

      expect(sentence()).toHaveTextContent(
        "Every trace, the judge reads the input and the output.",
      );
      await openTab("Query");
      expect(statementBox().value).toBe(
        "SELECT TraceId,\n  CapturedInput AS input,\n  CapturedOutput AS output\nFROM traces",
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
      await openTab("Plain words");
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
      await openTab("Plain words");

      const token = await within(sentence()).findByTestId("plain-condition-0");
      expect(token).toHaveTextContent("Custom condition");
      expect(token).toHaveAttribute("title", "SpanCount * 2 > 9");
      await user.click(token);
      expect(await screen.findByTestId("condition-sql")).toHaveTextContent("SpanCount * 2 > 9");
    });
  });

  describe("when a condition is added from the sentence", () => {
    /** @scenario "Adding a condition in Plain words prints it into the query" */
    it("prints it into the WHERE and shows the token at once", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.describeFails = true;
      renderEditor();

      await user.click(screen.getByTestId("plain-add-condition"));
      const form = await screen.findByTestId("condition-form");
      await user.selectOptions(within(form).getByLabelText("Field"), "input");
      await user.type(within(form).getByLabelText("Value"), "refund");
      await user.click(within(form).getByRole("button", { name: "Done" }));

      expect(within(sentence()).getByTestId("plain-condition-0")).toHaveTextContent(
        "Input mentions refund",
      );
      await openTab("Query");
      expect(statementBox().value).toContain(
        "WHERE positionCaseInsensitive(CapturedInput, 'refund') > 0",
      );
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
    it("selects it in the query and Plain words reads it", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderEditor();
      await openTab("Variables");

      await user.click(screen.getByTestId("variables-add-variable"));
      await user.click(await screen.findByTestId("variable-source-trace"));
      await openTab("Query");
      expect(statementBox().value).toContain("llm_readable_trace(TraceId, 8000) AS trace");

      await openTab("Plain words");
      expect(sentence()).toHaveTextContent(
        "the judge reads the input, the output and the trace as readable text.",
      );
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
      await openTab("Plain words");
      expect(screen.getByTestId("what-words-stale")).toHaveTextContent(
        "Fix the query to edit here.",
      );
      expect(sentence()).toHaveTextContent("the judge reads the input and the output.");
      expect(screen.getByTestId("plain-add-condition")).toBeDisabled();
    });
  });

  describe("when a statement written in words is refused", () => {
    /** @scenario "A statement written in words that does not parse names the issue where it was written" */
    it("names the issue in Plain words, keeps the words editable and opens Query on request", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      state.refuses = "conversation_bounded";
      renderEditor();

      await user.click(screen.getByTestId("plain-add-variable"));
      await user.click(await screen.findByTestId("variable-source-conversation"));

      const issue = await screen.findByTestId("what-words-issue");
      expect(issue).toHaveTextContent("This query cannot be saved.");
      expect(issue).toHaveTextContent("conversation_bounded is not allowed here.");
      expect(screen.getByTestId("plain-add-condition")).toBeEnabled();
      expect(screen.getByTestId("cost-strip-note")).toHaveTextContent(
        "Estimated once the query parses",
      );

      await user.click(within(issue).getByRole("button", { name: "Open Query" }));
      expect(await screen.findByTestId("query-issue")).toHaveTextContent(
        "conversation_bounded is not allowed here.",
      );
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
      expect(screen.getByTestId("cost-strip-note")).toHaveTextContent(
        "Estimated on the last 7 days",
      );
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
});

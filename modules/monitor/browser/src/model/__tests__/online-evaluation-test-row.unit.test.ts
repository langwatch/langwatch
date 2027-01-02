import { DEFAULT_JUDGE } from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import { judgedOnOf } from "../online-evaluation-judged-on.ts";
import {
  filterTextsOf,
  langyFeedbackQuestionOf,
  readableVariableOf,
  skipWordsOf,
  testRowLinesOf,
  testRowReadingOf,
} from "../online-evaluation-test-row.ts";

describe("skipWordsOf", () => {
  /** @scenario "A skip reason reads in plain words" */
  it("reads a known reason at the end of the details in plain words", () => {
    expect(skipWordsOf("Skipped: nothing_to_judge")).toBe(
      "The judge had nothing to read: the variables it reads were empty.",
    );
  });

  /** @scenario "A skip reason reads in plain words" */
  it("reads details naming no known reason as they are, and none as a fallback", () => {
    expect(skipWordsOf("The trace was deleted.")).toBe("The trace was deleted.");
    expect(skipWordsOf("some_unknown_reason")).toBe("some_unknown_reason");
    expect(skipWordsOf(null)).toBe("The judge returned no verdict for this trace.");
  });
});

describe("testRowReadingOf", () => {
  const conversation = [
    "# Conversation `c-1`",
    "- **Turns:** 2",
    "## System",
    "You help with a refund or an order.",
    "## Turn 1 · 2026-12-01T10:00:00Z · gpt · 1.2s",
    "**User:** Where is my order 4471? I need it before Friday, it is a present for my sister and I would like a refund if it is late.",
    "**Assistant:** It ships tomorrow.",
    "## Turn 2 · 2026-12-01T10:05:00Z · gpt · 1.0s",
    "**User:** Thanks, that works.",
    "**Assistant:** Enjoy.",
  ].join("\n");
  const ofConversation = (statement: string, more: Record<string, unknown> = {}) =>
    testRowReadingOf({
      conversationId: "c-1",
      variables: { ConversationId: "c-1", conversation, ...more },
      filterTexts: filterTextsOf(statement),
    });

  /** @scenario "A conversation row shows the message the query matched" */
  it("shows the message a filter's text is in, from a little before it", () => {
    const { match, note } = ofConversation(
      "SELECT TraceId FROM conversations WHERE Input ILIKE '%REFUND%' AND TraceCount > 1",
    );
    expect(note).toBe("2 turns");
    expect(match?.label).toBe("User");
    expect(match?.text).toMatch(/^….*refund if it is late\.$/);
    expect(match?.text).not.toContain("Where is my order");
  });

  /** @scenario "A conversation row shows the message the query matched" */
  it("reads a filter's quote the way the query stores it", () => {
    const quoting = ["# Conversation `c-1`", "## Turn 1", "**User:** I can't log in."].join("\n");
    for (const written of ["can\\'t log", "can''t log"]) {
      const { match } = testRowReadingOf({
        conversationId: "c-1",
        variables: { conversation: quoting },
        filterTexts: filterTextsOf(`SELECT TraceId WHERE Input ILIKE '%${written}%'`),
      });
      expect(match?.text).toContain("I can't log in.");
    }
  });

  /** @scenario "A conversation row shows the message the query matched" */
  it("never matches the system prompt", () => {
    const { match } = ofConversation("SELECT TraceId FROM conversations WHERE Input = 'You help'");
    expect(match).toBeUndefined();
  });

  /** @scenario "A conversation row shows the message the query matched" */
  it("shows a text the judge reads beside the conversation under its name", () => {
    expect(ofConversation("SELECT 1", { order: "4471 shipped" }).match).toEqual({
      label: "order",
      text: "4471 shipped",
    });
  });

  /** @scenario "A conversation row shows the message the query matched" */
  it("shows the last user message as the input when nothing specific matched", () => {
    expect(ofConversation("SELECT TraceId FROM conversations")).toEqual({
      note: "2 turns",
      input: "Thanks, that works.",
    });
  });

  /** @scenario "A conversation row shows the message the query matched" */
  it("adds nothing to a trace row", () => {
    expect(
      testRowReadingOf({ variables: { input: "hi", order: "4471" }, filterTexts: ["hi"] }),
    ).toEqual({});
  });
});

describe("a transcript with the agent's work", () => {
  const transcriptWith = (work: string) =>
    [
      "# Conversation `c-1`",
      "## Turn 1",
      "**User:**",
      "",
      "A refund?",
      "",
      work,
      "",
      "**Assistant:**",
      "",
      "Done.",
    ].join("\n");
  const LISTED = "**Steps:**\n\n- 10:00:00 tool issue_refund({}) → {}";

  /** @scenario "A conversation row shows what was said, not the steps between" */
  it.each([
    ["listed", LISTED, "- 10:00:00 tool issue_refund({}) → {}"],
    ["named in a line", "_Used 1 tool: issue_refund_", "issue_refund"],
  ])("keeps steps %s apart from the message before them", (_, work, steps) => {
    const conversation = transcriptWith(work);
    expect(
      testRowReadingOf({
        conversationId: "c-1",
        variables: { conversation },
        filterTexts: ["issue_refund"],
      }),
    ).toEqual({ input: "A refund?" });
    expect(readableVariableOf(conversation)).toEqual({
      kind: "turns",
      turns: [
        { role: "user", text: "A refund?" },
        { role: "steps", text: steps },
        { role: "assistant", text: "Done." },
      ],
    });
  });
});

describe("readableVariableOf", () => {
  /** @scenario "An opened Test it row reads its variables for a person" */
  it("reads a transcript as its messages with their roles", () => {
    const transcript = [
      "# Conversation `c-1`",
      "- **Turns:** 2",
      "## System",
      "You help with orders.",
      "## Turn 1 · 2026-12-01T10:00:00Z · gpt · 1.2s",
      "**User:**",
      "",
      "Where is my order 4471?",
      "**Assistant:**",
      "",
      "It ships tomorrow.",
      "---",
    ].join("\n");
    expect(readableVariableOf(transcript)).toEqual({
      kind: "turns",
      turns: [
        { role: "system", text: "You help with orders." },
        { role: "user", text: "Where is my order 4471?" },
        { role: "assistant", text: "It ships tomorrow." },
      ],
    });
  });

  /** @scenario "An opened Test it row reads its variables for a person" */
  it("reads JSON as a tree and plain text as it is", () => {
    expect(readableVariableOf({ order_id: 4471 })).toEqual({
      kind: "json",
      data: { order_id: 4471 },
    });
    expect(readableVariableOf('{"status":"shipped"}')).toEqual({
      kind: "json",
      data: { status: "shipped" },
    });
    expect(readableVariableOf("Returns take 5 days")).toEqual({
      kind: "text",
      text: "Returns take 5 days",
    });
    expect(readableVariableOf("  ")).toEqual({ kind: "text", text: "empty" });
    expect(readableVariableOf(3)).toEqual({ kind: "text", text: "3" });
  });
});

describe("langyFeedbackQuestionOf", () => {
  /** @scenario "A verdict the member disagrees with goes to Langy with a note" */
  it("names the prompt, each disagreed verdict and the member's note", () => {
    const question = langyFeedbackQuestionOf({
      judgedOn: judgedOnOf({
        judge: { ...DEFAULT_JUDGE, engine: "llm_judge", prompt: "Is {{output}} polite?" },
        statement: "SELECT TraceId FROM traces",
      }),
      disagreements: [{ traceId: "trace_2", verdict: "fail" }],
      note: " It was polite. ",
    });
    expect(question).toContain("Is {{output}} polite?");
    expect(question).toContain("- trace trace_2: the judge said fail");
    expect(question).toContain("Why I disagree: It was polite.");
    expect(question).toContain("change the prompt in this editor ");
    expect(question).toContain("everything else it fails today still fails");
    expect(question).toContain("as a rule that names its result");
  });

  /** @scenario "Langy is asked about what the judge runs on" */
  it.each([
    { engine: "code" as const, text: DEFAULT_JUDGE.code, change: "the code" },
    { engine: "query" as const, text: "SELECT TraceId FROM traces", change: "the query" },
    { engine: "topics" as const, text: "SELECT TraceId FROM traces", change: "the query" },
    { engine: "pii" as const, text: "Email addresses", change: "what PII detection looks for" },
  ])("names what $engine runs on, and never the unused prompt", ({ engine, text, change }) => {
    const judge = { ...DEFAULT_JUDGE, engine };
    const question = langyFeedbackQuestionOf({
      judgedOn: judgedOnOf({ judge, statement: "SELECT TraceId FROM traces" }),
      disagreements: [{ traceId: "trace_2", verdict: "fail" }],
      note: "",
    });
    expect(question).toContain(text);
    expect(question).toContain(`change ${change} in this editor `);
    expect(question).not.toContain(DEFAULT_JUDGE.prompt);
  });
});

const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";

describe("testRowLinesOf", () => {
  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("names a trace whose only variable is a number by its short id", () => {
    expect(testRowLinesOf({ traceId: TRACE_ID, variables: { matched: 0 } })).toEqual({
      title: "trace 7f3a91c2",
      subtitle: "matched 0",
    });
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("reads every value by name, numbers grouped, empty ones as empty", () => {
    expect(
      testRowLinesOf({
        traceId: TRACE_ID,
        variables: { matched: true, tokens: 48210, input: "", note: null },
      }),
    ).toEqual({
      title: "trace 7f3a91c2",
      subtitle: "matched true · tokens 48,210 · input empty · note empty",
    });
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("shortens an id past its trace_ prefix, which every id shares", () => {
    expect(
      testRowLinesOf({ traceId: "trace_lK2x9QmZ7f3a91c2", variables: { matched: 1 } }).title,
    ).toBe("trace 7f3a91c2");
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("does not take a number written as text for a headline", () => {
    expect(testRowLinesOf({ traceId: TRACE_ID, variables: { matched: "0" } }).title).toBe(
      "trace 7f3a91c2",
    );
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("reads the first two texts as the trace's lines", () => {
    expect(
      testRowLinesOf({
        traceId: TRACE_ID,
        variables: { input: "Invoice batch\nfor 31 suppliers", output: "Done", matched: 1 },
      }),
    ).toEqual({ title: "Invoice batch for 31 suppliers", subtitle: "Done" });
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("puts the short id and the other values under a single text", () => {
    expect(
      testRowLinesOf({ traceId: TRACE_ID, variables: { input: "Match PO 4471", tokens: 2804 } }),
    ).toEqual({ title: "Match PO 4471", subtitle: "trace 7f3a91c2 · tokens 2,804" });
    expect(testRowLinesOf({ traceId: TRACE_ID, variables: { input: "Hi" } }).subtitle).toBe(
      "trace 7f3a91c2",
    );
  });

  describe("given a conversation-level row", () => {
    const transcript =
      "# Conversation `qa-run4`\n\n- **Turns:** 3\n- **Started:** 2026-12-18\n\n## Turn 1";

    /** @scenario "A Test it row at conversation level reads its turns and last user message" */
    it("names the conversation and its turns, not the transcript's markdown", () => {
      expect(
        testRowLinesOf({
          traceId: TRACE_ID,
          conversationId: "qa-run4",
          variables: { TraceId: TRACE_ID, ConversationId: "qa-run4", conversation: transcript },
        }),
      ).toEqual({ title: "Conversation qa-run4 · 3 turns", subtitle: "trace 7f3a91c2" });
    });

    /** @scenario "A Test it row at conversation level reads its turns and last user message" */
    it("leaves the turns out when no transcript states them, and keeps other values", () => {
      expect(
        testRowLinesOf({
          traceId: TRACE_ID,
          conversationId: "c-1",
          variables: { ConversationId: "c-1", tokens: 1200 },
        }),
      ).toEqual({ title: "Conversation c-1", subtitle: "trace 7f3a91c2 · tokens 1,200" });
    });

    it("says turn for a single one", () => {
      expect(
        testRowLinesOf({
          traceId: TRACE_ID,
          conversationId: "c-1",
          variables: { conversation: "- **Turns:** 1" },
        }).title,
      ).toBe("Conversation c-1 · 1 turn");
    });
  });
});

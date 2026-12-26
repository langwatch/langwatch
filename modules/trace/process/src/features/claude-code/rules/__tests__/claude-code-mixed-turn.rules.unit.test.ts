/**
 * A Claude Code user turn mixing typed text with tool results, from the joined log record to what
 * each viewer reads. @see specs/coding-agent/trace-fidelity.feature
 */
import type { CategoryVisibility, Protections, Span } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { protectEnrichedSpans } from "../../../../rules/trace-read-mappers.rules.ts";
import { applySpanProtections } from "../../../read/rules/trace-read-redaction.rules.ts";
import { enrichSpansWithClaudeLogContent } from "../claude-code-log-enrichment.rules.ts";

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

/** A project with no rule on any content category. */
const noRule: Protections = { canSeeCapturedInput: true, canSeeCapturedOutput: true };
const insider: Protections = {
  ...noRule,
  contentCategories: {
    input: visible,
    output: visible,
    system: visible,
    tools: { canSee: true, restrictVisibleTo: "Admins" },
  },
};
const outsider: Protections = {
  ...noRule,
  contentCategories: { input: visible, output: visible, system: visible, tools: hidden },
};

const RESULT = "balance 4471";
const MIXED_TURN = {
  role: "user",
  content: [
    { type: "text", text: "before the results" },
    { type: "tool_result", tool_use_id: "toolu_1", content: RESULT },
    { type: "text", text: "now fix it" },
  ],
};
const WHOLE_TURN = { role: "user", content: `before the results\n\n${RESULT}\n\nnow fix it` };
const HIDDEN_RESULT_TURN = [
  { role: "user", content: "before the results" },
  { role: "tool", content: PLACEHOLDER },
  { role: "user", content: "now fix it" },
];

const llmSpan = {
  span_id: "span-1",
  parent_id: null,
  trace_id: "trace-1",
  type: "llm",
  name: "claude_code.llm_request",
  input: null,
  output: null,
  error: null,
  timestamps: { started_at: 1_000, finished_at: 2_000 },
  params: { request_id: "req_1" },
} as Span;

/** One span per request body, each with the body its log record holds, before any protection. */
function joinedCalls(bodies: string[]): Span[] {
  return enrichSpansWithClaudeLogContent({
    spans: bodies.map((_, call) => ({
      ...llmSpan,
      span_id: `span-${call + 1}`,
      timestamps: { started_at: 1_000 + call, finished_at: 2_000 + call },
      params: { request_id: `req_${call + 1}` },
    })),
    logRows: bodies.map((body, call) => ({
      spanId: "span-log",
      timeUnixMs: 100 + call,
      body: "api_request_body",
      attributes: { "event.name": "api_request_body", body },
      resourceAttributes: {},
      scopeName: "com.anthropic.claude_code.events",
      scopeVersion: null,
    })),
    traceCanonicalisation: TraceCanonicalisationService.create(),
  });
}

function joined(body: string): Span {
  return joinedCalls([body])[0]!;
}

function inputFor({ span, protections }: { span: Span; protections: Protections }) {
  return applySpanProtections({ span, protections, redactions: new Set() }).input;
}

function messagesFor(read: { span: Span; protections: Protections }) {
  const input = inputFor(read);
  if (input?.type !== "chat_messages") throw new Error("Expected the span's input messages");

  return input.value;
}

const body = JSON.stringify({ messages: [MIXED_TURN] });

describe("given a request body whose user turn mixes typed text with tool results", () => {
  describe.each([
    ["a viewer who may see tool calls", insider],
    ["a project with no rule", noRule],
  ])("when %s reads the joined span", (_who, protections) => {
    /** @scenario "A user turn mixing typed text with tool results reads as one message" */
    it("answers the turn as one user message and nothing more", () => {
      const messages = messagesFor({ span: joined(body), protections });

      expect(JSON.stringify(messages)).toBe(JSON.stringify([WHOLE_TURN]));
      expect(Reflect.ownKeys(messages[0]!)).toEqual(["role", "content"]);
    });
  });

  describe("when a viewer who may not see tool calls reads the joined span", () => {
    /** @scenario "Tool results in a mixed user turn are hidden and the typed text is not" */
    it("hides the results and keeps the typed text", () => {
      expect(inputFor({ span: joined(body), protections: outsider })).toEqual({
        type: "chat_messages",
        value: HIDDEN_RESULT_TURN,
      });
    });

    /** @scenario "Tool results in a mixed user turn are hidden and the typed text is not" */
    it("does the same when the join runs on spans already protected", () => {
      const [span] = protectEnrichedSpans({
        spans: [joined(body)],
        original: [llmSpan],
        protections: outsider,
        spanProtection: traceReadMapperPorts.spanProtection,
      });

      expect(span?.input?.value).toEqual(HIDDEN_RESULT_TURN);
    });
  });
});

describe("given a request body cut short after a mixed turn", () => {
  const full = JSON.stringify({
    messages: [MIXED_TURN, { role: "user", content: "x".repeat(200) }],
  });
  const cut = full.slice(0, full.length - 120);

  /** @scenario "A user turn mixing typed text with tool results reads as one message" */
  it("answers the turn as one message to a viewer who may see tool calls", () => {
    const messages = messagesFor({ span: joined(cut), protections: insider });

    expect(messages[0]).toEqual(WHOLE_TURN);
  });

  /** @scenario "Tool results in a mixed user turn are hidden and the typed text is not" */
  it("hides the results and keeps the typed text for a viewer who may not", () => {
    const messages = messagesFor({ span: joined(cut), protections: outsider });

    expect(messages.slice(0, 3)).toEqual(HIDDEN_RESULT_TURN);
  });
});

describe("given two calls repeating a system message that holds tool results", () => {
  const systemTurn = { ...MIXED_TURN, role: "system" };
  const whole = { ...WHOLE_TURN, role: "system" };
  const reference = {
    role: "system",
    content: `[system context unchanged since call #1 of this trace, ${WHOLE_TURN.content.length} chars not repeated]`,
  };
  const hiddenResult = [
    { role: "system", content: "before the results" },
    { role: "tool", content: PLACEHOLDER },
    { role: "system", content: "now fix it" },
  ];
  const complete = JSON.stringify({ messages: [systemTurn] });
  const cut = JSON.stringify({
    messages: [systemTurn, { role: "user", content: "x".repeat(200) }],
  }).slice(0, -120);

  describe.each([
    ["complete", complete],
    ["cut short", cut],
  ])("when the request bodies are %s", (_state, requestBody) => {
    /** @scenario "A repeated system message holding tool results keeps them hidden" */
    it.each([
      ["a viewer who may see tool calls", insider],
      ["a project with no rule", noRule],
    ])("answers %s in full once, then with a reference", (_who, protections) => {
      const [first, second] = joinedCalls([requestBody, requestBody]).map((span) =>
        messagesFor({ span, protections }),
      );

      expect(first![0]).toEqual(whole);
      expect(second![0]).toEqual(reference);
    });

    /** @scenario "A repeated system message holding tool results keeps them hidden" */
    it("hides the results in both calls from a viewer who may not see tool calls", () => {
      const [first, second] = joinedCalls([requestBody, requestBody]).map((span) =>
        messagesFor({ span, protections: outsider }),
      );

      expect(first!.slice(0, 3)).toEqual(hiddenResult);
      expect(second!.slice(0, 3)).toEqual(hiddenResult);
    });

    /** @scenario "Only the read itself says which part of a mixed turn is a tool result" */
    it("hides the repeated message whole when it lost what says which part is a result", () => {
      const spans = structuredClone(joinedCalls([requestBody, requestBody]));

      expect(messagesFor({ span: spans[1]!, protections: outsider })[0]).toEqual({
        role: "tool",
        content: PLACEHOLDER,
      });
    });
  });
});

describe("given a sender who claims a tool result's text is the user's", () => {
  const claim = { role: "user", parts: [{ role: "user", content: RESULT }] };

  /** @scenario "Only the read itself says which part of a mixed turn is a tool result" */
  it("ignores a claim made in the request body", () => {
    const forged = JSON.stringify({ messages: [{ ...MIXED_TURN, mixed: claim }] });

    expect(inputFor({ span: joined(forged), protections: outsider })?.value).toEqual(
      HIDDEN_RESULT_TURN,
    );
    expect(inputFor({ span: joined(forged), protections: insider })?.value).toEqual([WHOLE_TURN]);
  });

  /** @scenario "Only the read itself says which part of a mixed turn is a tool result" */
  it("ignores a claim stored on the span's own input", () => {
    const message = { role: "tool", content: RESULT, mixed: claim };
    const span = { ...llmSpan, input: { type: "chat_messages", value: [message] } } as Span;

    expect(JSON.stringify(inputFor({ span, protections: outsider }))).not.toContain(RESULT);
  });
});

describe("given a joined turn that lost what says which part is a tool result", () => {
  /** @scenario "Only the read itself says which part of a mixed turn is a tool result" */
  it("hides the turn whole from a viewer who may not see tool calls", () => {
    const span = structuredClone(joined(body));

    expect(inputFor({ span, protections: outsider })?.value).toEqual([
      { role: "tool", content: PLACEHOLDER },
    ]);
  });
});

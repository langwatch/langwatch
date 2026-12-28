/**
 * Tool steps an agent writes as labelled text (ReAct), judged by the whole conversation.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { CategoryVisibility, Protections, Span } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applySpanProtections } from "../trace-read-redaction.rules.ts";
import { hideToolTurns } from "../trace-tool-turn-redaction.rules.ts";

const SECRET = "balance 9120, account 4471";
const P = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };

function viewerWith({ canSee }: { canSee: boolean }): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: visible,
      output: visible,
      system: visible,
      tools: { canSee, restrictVisibleTo: "Admins" },
    },
  };
}

const hide = (value: unknown): unknown =>
  hideToolTurns({ value, placeholder: P, place: "value", isModelStep: true });

const user = (content: unknown) => ({ role: "user", content });
const assistant = (content: unknown) => ({ role: "assistant", content });

const QUESTION = user("What is my balance?");
const CALL = "Thought: I need the balance.\nAction: lookup\nAction Input: ";
/** LlamaIndex's ReAct agent: the call is the assistant's message and the result the user's. */
const conversationWith = ({ input, result }: { input: string; result: string }) => [
  QUESTION,
  assistant(`${CALL}${input}`),
  user(`Observation: ${result}`),
];
const CAPTURED = conversationWith({ input: `{"account": "4471"}`, result: SECRET });
const SHOWN = conversationWith({ input: P, result: P });

/** A model's step that holds one conversation as its input, its output and two attributes. */
function stepOf(conversation: ReturnType<typeof user>[]): Span {
  return {
    span_id: "span-1",
    trace_id: "trace-1",
    type: "llm",
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    input: { type: "chat_messages", value: conversation },
    output: { type: "json", value: conversation },
    params: {
      gen_ai: {
        input: { messages: JSON.stringify(conversation) },
        output: { messages: conversation },
      },
    },
  } as Span;
}

describe("given a labelled call and its result in two messages", () => {
  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("hides the result in the input, the output and the message attributes", () => {
    const { input, output, params } = applySpanProtections({
      span: stepOf(CAPTURED),
      protections: viewerWith({ canSee: false }),
      redactions: new Set(),
    });

    expect({ input, output, params }).toEqual({
      input: stepOf(SHOWN).input,
      output: stepOf(SHOWN).output,
      params: stepOf(SHOWN).params,
    });
  });

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("shows a viewer who can see tool calls the step as captured", () => {
    const { input, output, params } = applySpanProtections({
      span: stepOf(CAPTURED),
      protections: viewerWith({ canSee: true }),
      redactions: new Set(),
    });

    expect({ input, output, params }).toMatchObject({
      input: stepOf(CAPTURED).input,
      output: stepOf(CAPTURED).output,
      params: stepOf(CAPTURED).params,
    });
  });

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("hides the result in text parts, below a first line and whatever message comes first", () => {
    const result = user([{ type: "text", text: `Step 1\nObservation: ${SECRET}` }]);
    const hidden = user([{ type: "text", text: `Step 1\nObservation: ${P}` }]);
    const call = assistant("Action 1: lookup");

    expect(hide([call, result])).toEqual([call, hidden]);
    expect(hide([result, call])).toEqual([hidden, call]);
    expect(hide({ messages: [call, result] })).toEqual({ messages: [call, hidden] });
  });

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("hides an action's own words where another message holds its result", () => {
    const call = assistant("Thought: I need it.\nAction: search account 4471");

    expect(hide([call, user(`Observation: ${SECRET}`)])).toEqual([
      assistant(`Thought: I need it.\nAction: ${P}`),
      user(`Observation: ${P}`),
    ]);
  });

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("reads what is already hidden the same again", () => {
    expect(hide(SHOWN)).toEqual(SHOWN);
  });
});

describe("given a printed list of calls and its result, with no action label", () => {
  /** smolagents' CodeAgent: the call is a printed list and the result the user's message. */
  const printed = assistant(
    `Calling tools:\n[{'id': 'call_1', 'type': 'function', 'function': {'name': 'python_interpreter', 'arguments': 'balance(4471)'}}]`,
  );
  const captured = [printed, user(`Observation:\nExecution logs:\n${SECRET}`)];

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("hides the result in the input messages and in gen_ai.input.messages", () => {
    const { input, params } = applySpanProtections({
      span: stepOf(captured),
      protections: viewerWith({ canSee: false }),
      redactions: new Set(),
    });
    const inputMessages = (input as { value: unknown[] }).value;
    const attribute = (params as { gen_ai: { input: { messages: string } } }).gen_ai.input.messages;

    expect(inputMessages[1]).toEqual(user(`Observation: ${P}`));
    expect((JSON.parse(attribute) as unknown[])[1]).toEqual(user(`Observation: ${P}`));
  });

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("shows an observation where no message calls a tool", () => {
    const value = [
      assistant("Calling tools: [see the docs](https://example.com)"),
      user("Observation: the valve leaks."),
    ];

    expect(hide(value)).toEqual(value);
  });
});

describe("given a report with an observation in a conversation that asks for no tool", () => {
  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("shows it alone, beside an answer and beside a to-do list", () => {
    const report = user("Observation: the valve leaks.\nRecommendation: replace it.");

    for (const value of [
      [report],
      [report, assistant("Thank you, I will order a valve.")],
      [user("To do:\n- Action: call the customer\n- Owner: Ana"), report],
      [assistant('Use the labels "Action:" and "Action Input:".'), report],
    ]) {
      expect(hide(value)).toEqual(value);
      expect(hide(JSON.stringify(value))).toBe(JSON.stringify(value));
    }
  });
});

describe("given an answer that stops at the call it writes", () => {
  /** @scenario "An action that holds its own arguments is hidden without a result" */
  it("hides the call and shows the thought before it", () => {
    for (const [text, expected] of [
      ["Thought: I need it.\nAction: Search[acct 4471]", `Thought: I need it.\nAction: ${P}`],
      ['Thought: I need it.\nAction: search("acct 4471")', `Thought: I need it.\nAction: ${P}`],
      ["Thought 1: Hm.\nAction 1: Search[acct 4471]", `Thought 1: Hm.\nAction 1: ${P}`],
      ["Thought: I need it.\nAction: Search[acct 4471", `Thought: I need it.\nAction: ${P}`],
      ["I need it.\nAction 2: Search[acct 4471]", `I need it.\nAction 2: ${P}`],
    ] as const) {
      expect(hide(text)).toBe(expected);
      expect(hide([assistant(text)])).toEqual([assistant(expected)]);
      expect(hide(expected)).toBe(expected);
    }
  });

  /** @scenario "An action that holds its own arguments is hidden without a result" */
  it("shows a to-do list, a tool's bare name and an action in words", () => {
    for (const text of [
      "To do:\n- Action: call the customer\n- Action: email Ana (finance)\n- Owner: Ana",
      "Thought: we are late.\nAction: call the customer (today)",
      "Thought: I need it.\nAction: lookup",
      "Thought: start over.\nAction: reset()",
      "Action: addItem(item) puts an item in the basket.",
    ]) {
      expect(hide(text)).toBe(text);
      expect(hide([assistant(text)])).toEqual([assistant(text)]);
    }
  });
});

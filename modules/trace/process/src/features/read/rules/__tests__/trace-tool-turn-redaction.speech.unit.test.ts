/**
 * Questions and answers that no plain chat message holds: which are shown, and what hides them.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it } from "vitest";

import { hideToolTurns } from "../trace-tool-turn-redaction.rules.ts";
import {
  HIDDEN_SHAPES,
  langChain,
  MESSAGE_UNDER_OUTPUT,
  otlp,
  SECRET,
  SHOWN_ON_MODEL_STEP,
  UNLISTED_NAMES,
} from "./unmarked-tool-data.fixtures.ts";

const P = "[REDACTED] (visible to Admins)";
const SAID = "It is in good standing.";

/** What a viewer outside the audience reads of a step's own input or output. */
const hide = (value: unknown): unknown => hideToolTurns({ value, placeholder: P, place: "value" });
const hideOnModelStep = (value: unknown): unknown =>
  hideToolTurns({ value, placeholder: P, place: "value", isModelStep: true });
const STEPS: [step: string, read: (value: unknown) => unknown][] = [
  ["a model's step", hideOnModelStep],
  ["any other step", hide],
];

/** A value as an object, as JSON text and as LangWatch's typed value. */
const formsOf = (value: unknown): unknown[] => [
  value,
  JSON.stringify(value),
  { type: "json", value },
];

function expectShown({ read, value }: { read: (value: unknown) => unknown; value: unknown }) {
  for (const form of formsOf(value)) expect(read(form)).toEqual(form);
}

function expectHidden({ read, value }: { read: (value: unknown) => unknown; value: unknown }) {
  for (const form of formsOf(value)) expect(JSON.stringify(read(form))).not.toContain(SECRET);
}

describe.each(STEPS)("given tool data on %s", (_step, read) => {
  /** @scenario "One tool mark hides every named field of a value" */
  it.each(HIDDEN_SHAPES)("hides %s", (_shape, value) => {
    expectHidden({ read, value });
  });

  /** @scenario "Content of an unknown shape is hidden" */
  it.each(UNLISTED_NAMES)("hides a field named %s", (_name, value) => {
    expectHidden({ read, value });
  });
});

describe("given a value nothing marks as a tool's", () => {
  /** @scenario "Tool data that nothing marks is not recognised" */
  it("shows plain text and a user's message under output on a step of any type", () => {
    for (const [, read] of STEPS) {
      expect(read(SECRET)).toBe(SECRET);
      expectShown({ read, value: MESSAGE_UNDER_OUTPUT });
    }
  });

  /** @scenario "Tool data that nothing marks is not recognised" */
  it.each(SHOWN_ON_MODEL_STEP)("shows %s on a model's step alone", (_shape, value) => {
    expectShown({ read: hideOnModelStep, value });
    expectHidden({ read: hide, value });
  });
});

describe("given a field named as speech", () => {
  const names = ["question", "prompt", "system", "instructions", "user_msg", "answer"];

  /** @scenario "A field named as speech is shown in a value with no tool mark" */
  it.each(names)("shows a %s on a step of any type", (name) => {
    for (const [, read] of STEPS) expectShown({ read, value: { [name]: SAID } });
  });

  /** @scenario "A field named as speech is shown in a value with no tool mark" */
  it.each(["Question", "sql_question", "answer_text", "questions"])(
    "hides a %s, which is not that name",
    (name) => {
      expect(hide({ [name]: SAID })).toBe(P);
    },
  );

  /** @scenario "A field named as speech is shown in a value with no tool mark" */
  it("keeps it beside what a request offers and beside empty tool fields", () => {
    const state = { question: SAID, tool_calls: [], tool_required: false, function_count: 3 };
    const request = { prompt: SAID, tool_choice: "auto", tools: [{ name: "lookup" }] };

    expect(hide(state)).toEqual({ ...state, tool_required: P, function_count: P });
    expect(hide(request)).toEqual({ ...request, tool_choice: P });
  });

  /** @scenario "A field named as speech is shown in a value with no tool mark" */
  it("shows its text up to the first line that is more than text", () => {
    expect(hide({ answer: `${SAID}\n{"balance":912}` })).toEqual({ answer: `${SAID}\n${P}` });
  });
});

/** Where a name counts as speech because what was sent says who spoke, but for a model's step. */
const WITH_SPEAKER: [evidence: string, around: (field: object) => unknown][] = [
  [
    "a message beside another speaker's",
    (field) => [
      { role: "user", content: "hi" },
      { role: "assistant", content: field },
    ],
  ],
  [
    "a message as JSON text beside another speaker's",
    (field) => [
      { role: "user", content: "hi" },
      { role: "assistant", content: JSON.stringify(field) },
    ],
  ],
  ["a message of a request", (field) => ({ messages: [{ role: "user", content: field }] })],
  ["a message with a refusal", (field) => [{ role: "assistant", content: field, refusal: null }]],
  ["LangChain's message", (field) => [{ type: "ai", content: field }]],
];

/** Where nobody, or only our own intake, says that anyone spoke. */
const WITHOUT_SPEAKER: [place: string, around: (field: object) => unknown][] = [
  ["alone", (field) => field],
  ["in the message intake writes", (field) => [{ role: "assistant", content: field }]],
  [
    "in the message intake writes, as JSON text",
    (field) => [{ role: "user", content: JSON.stringify(field) }],
  ],
  [
    "in the message intake writes for an event",
    (field) => [{ role: "assistant", content: field, finish_reason: "stop" }],
  ],
  [
    "in one of the messages intake writes for several events",
    (field) => [
      { role: "assistant", content: "hi" },
      { role: "assistant", content: field },
    ],
  ],
  [
    "beside a message that has a speaker",
    (field) => ({ ...field, messages: [{ role: "user", content: "hi" }] }),
  ],
];

const SHARED_NAMES = ["response", "output", "outputs", "input", "inputs", "query", "query_str"];

describe.each(SHARED_NAMES)("given a %s, which a tool's data is named too", (name) => {
  /** @scenario "A name a tool's data has too is shown only where someone is known to speak" */
  it("shows it on a model's step", () => {
    expectShown({ read: hideOnModelStep, value: { [name]: SAID } });
  });

  /** @scenario "A name a tool's data has too is shown only where someone is known to speak" */
  it.each(WITH_SPEAKER)("shows it in %s", (_evidence, around) => {
    expect(JSON.stringify(hide(around({ [name]: SAID })))).toContain(SAID);
    expect(hide(JSON.stringify(around({ [name]: SAID })))).toContain(SAID);
  });

  /** @scenario "A name a tool's data has too is shown only where someone is known to speak" */
  it.each(WITHOUT_SPEAKER)("hides it %s", (_place, around) => {
    expectHidden({ read: hide, value: around({ [name]: SECRET }) });
  });

  /** @scenario "A name a tool's data has too is shown only where someone is known to speak" */
  it("shows the messages and the question it holds all the same", () => {
    expectShown({ read: hide, value: { [name]: { question: SAID } } });
    expectShown({ read: hide, value: { [name]: [{ role: "user", content: SAID }] } });
  });
});

describe("given LangChain's messages", () => {
  /** @scenario "LangChain's messages are shown by who spoke them" */
  it.each(["human", "ai", "system"])("shows one of type %s, alone or under data", (type) => {
    const message = { type, content: SAID };

    expectShown({ read: hide, value: { messages: [message] } });
    expect(hide({ messages: [{ type, data: message }] })).toEqual({
      messages: [{ type: P, data: message }],
    });
  });

  /** @scenario "LangChain's messages are shown by who spoke them" */
  it.each([
    ["HumanMessage", "human"],
    ["AIMessage", "ai"],
    ["AIMessageChunk", "ai"],
    ["SystemMessage", "system"],
  ])("shows a constructed %s, with the type its class gives it", (name, type) => {
    const constructed = langChain(name, { content: SAID });

    expect(hide({ output: { messages: [constructed] } })).toEqual({
      output: { messages: [{ ...constructed, lc: P, id: P, kwargs: { type, content: SAID } }] },
    });
  });

  /** @scenario "LangChain's messages are shown by who spoke them" */
  it("shows a generation's message and hides its bare text", () => {
    const message = { type: "ai", content: SAID };
    const generations = [[{ type: "ChatGeneration", text: SECRET, message }]];

    expect(hide({ generations })).toEqual({
      generations: [[{ type: "ChatGeneration", text: P, message }]],
    });
  });

  /** @scenario "LangChain's messages are shown by who spoke them" */
  it("hides a tool's message and keeps the one beside it", () => {
    const messages = [
      langChain("HumanMessage", { type: "human", content: SAID }),
      langChain("ToolMessage", { type: "tool", content: SECRET, tool_call_id: "c1" }),
    ];
    const shown = JSON.stringify(hide({ messages }));

    expect(shown).toContain(SAID);
    expect(shown).not.toContain(SECRET);
  });
});

describe("given an assistant's JSON answer", () => {
  const structured = JSON.stringify({ sentiment: SAID, tags: [SAID] });
  const conversation = (content: unknown) => [
    { role: "user", content: "How is it?" },
    { role: "assistant", content },
  ];

  /** @scenario "An assistant's JSON answer is shown whole on a model's step alone" */
  it("shows every field of it on a model's step", () => {
    expectShown({ read: hideOnModelStep, value: conversation(structured) });
  });

  /** @scenario "An assistant's JSON answer is shown whole on a model's step alone" */
  it("hides the names on no list on any other step", () => {
    expect(hide(conversation(structured))).toEqual(conversation(P));
    expectShown({ read: hide, value: conversation(JSON.stringify({ answer: SAID })) });
  });

  /** @scenario "An assistant's JSON answer is shown whole on a model's step alone" */
  it("hides a user's JSON with the same names on a model's step", () => {
    expect(hideOnModelStep([{ role: "user", content: structured }])).toEqual([
      { role: "user", content: P },
    ]);
  });

  /** @scenario "An assistant's JSON answer is shown whole on a model's step alone" */
  it("reads a list of text parts as the message's own", () => {
    const parts = JSON.stringify([{ type: "text", text: SAID }]);

    expectShown({ read: hide, value: conversation(parts) });
  });

  /** @scenario "An assistant's JSON answer is shown whole on a model's step alone" */
  it.each(["content", "words"] as const)("hides JSON in %s that no message holds", (place) => {
    const value = JSON.stringify({ answer: SAID });

    expect(hideToolTurns({ value, placeholder: P, place, isModelStep: true })).toBe(P);
  });
});

describe("given a provider's built-in tool item in a model's output", () => {
  const answered = (json: unknown) => [{ role: "assistant", content: JSON.stringify(json) }];

  /** @scenario "A provider's built-in tool item is hidden" */
  it.each([
    "file_search_call",
    "code_interpreter_call",
    "web_search_call",
    "image_generation_call",
    "computer_call",
    "computer_call_output",
    "local_shell_call",
    "local_shell_call_output",
    "shell_call",
    "shell_call_output",
    "apply_patch_call",
    "apply_patch_call_output",
    "custom_tool_call",
    "custom_tool_call_output",
    "mcp_call",
    "mcp_approval_request",
    "mcp_approval_response",
    "mcp_list_tools",
    "server_tool_use",
    "web_search_tool_result",
    "code_execution_tool_result",
    "bash_code_execution_tool_result",
  ])("hides a %s and keeps the message beside it", (type) => {
    const item = { type, code: SECRET };
    const message = {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: SAID }],
    };

    expect(hideOnModelStep(answered([item]))).toEqual([{ role: "assistant", content: P }]);
    const shown = hideOnModelStep([item, message]);
    expect(JSON.stringify(shown)).not.toContain(SECRET);
    expect(shown).toEqual([expect.anything(), message]);
  });

  /** @scenario "A provider's built-in tool item is hidden" */
  it.each<[what: string, answer: unknown]>([
    ["a type of the customer's own", { type: "phone_call", note: SAID }],
    ["a type in prose", { type: "A web search call, or a shell call", note: SAID }],
    ["keys that end in call", { phone_call: SAID, last_call: SAID }],
    ["values that end in call", { reason: "conference call", next: "last_call" }],
    ["a built-in item's name outside a type", { topic: "web_search_call" }],
  ])("shows an answer with %s", (_what, answer) => {
    expectShown({ read: hideOnModelStep, value: answered(answer) });
  });
});

describe("given a conversation in a wrapper a tracing library adds", () => {
  const message = { role: "user", content: [{ type: "text", text: SAID }] };

  /** @scenario "A supported framework's questions and answers stay visible" */
  it("reads OTLP's key-value list as the record it stands for", () => {
    expect(hide([otlp(message)])).toEqual([message]);
    expect(hide(JSON.stringify([otlp(message)]))).toBe(JSON.stringify([message]));
  });

  /** @scenario "A supported framework's questions and answers stay visible" */
  it("reads OpenInference's numbered parts", () => {
    const part = { message_content: { type: "text", text: SAID } };

    expectShown({ read: hide, value: [{ role: "user", contents: { 0: part, 1: part } }] });
  });

  /** @scenario "A supported framework's questions and answers stay visible" */
  it("reads each typed value of a list", () => {
    const list = [
      { type: "text", value: SAID },
      { type: "json", value: { question: SAID } },
    ];

    expect(hide(list)).toEqual(list);
  });
});

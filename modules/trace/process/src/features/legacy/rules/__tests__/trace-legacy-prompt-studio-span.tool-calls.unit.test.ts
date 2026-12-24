/**
 * The playground's messages and prompt variables hide tool turns as the span detail does.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { CategoryVisibility, Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { createTestSpan } from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { mapSpansToDetailDtos } from "../../../../rules/trace-read-mappers.rules.ts";
import {
  derivePromptStudioSpan,
  type PromptStudioSpanRow,
} from "../trace-legacy-prompt-studio-span.rules.ts";
import { mapNormalizedSpanToSpan } from "../trace-legacy-span-mapping.rules.ts";

const RESULT = "balance 9120 on account 4471";
const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function protectionsFor(tools: CategoryVisibility): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

function row({
  spanId,
  parentSpanId = null,
  startTime = 0,
  attributes = {},
}: {
  spanId: string;
  parentSpanId?: string | null;
  startTime?: number;
  attributes?: Record<string, unknown>;
}): PromptStudioSpanRow {
  return {
    SpanId: spanId,
    TraceId: "trace-1",
    ParentSpanId: parentSpanId,
    SpanName: spanId,
    SpanAttributes: attributes,
    StartTime: startTime,
    EndTime: startTime + 10,
    DurationMs: 10,
    StatusCode: 1,
    StatusMessage: null,
  };
}

const LLM = { "langwatch.span.type": "llm" };

function open({ rows, tools }: { rows: PromptStudioSpanRow[]; tools: CategoryVisibility }) {
  return derivePromptStudioSpan({ rows, spanId: "call", protections: protectionsFor(tools) });
}

/** Prompt variables holding a tool result as a list of turns and inside a JSON string. */
const variablesWith = (result: string) => ({
  question: "what is my balance?",
  history: [{ role: "tool", tool_call_id: "c1", content: result }],
  transcript: JSON.stringify([{ type: "function_call_output", call_id: "c1", output: result }]),
});
const readVariablesWith = (result: string) => {
  const variables = variablesWith(result);
  return { ...variables, history: JSON.stringify(variables.history) };
};
const promptAttributes = (variables: Record<string, unknown>) => ({
  "langwatch.prompt.id": "support:3",
  "langwatch.prompt.variables": JSON.stringify({ type: "json", value: variables }),
});

describe("given prompt variables that hold tool turns", () => {
  const sources = [
    {
      source: "the model call itself",
      rows: [
        row({ spanId: "call", attributes: { ...LLM, ...promptAttributes(variablesWith(RESULT)) } }),
      ],
    },
    {
      source: "the span that compiled the prompt",
      rows: [
        row({ spanId: "root" }),
        row({
          spanId: "compile",
          parentSpanId: "root",
          startTime: 1,
          attributes: promptAttributes(variablesWith(RESULT)),
        }),
        row({ spanId: "call", parentSpanId: "root", startTime: 2, attributes: LLM }),
      ],
    },
  ];

  describe("when a viewer who cannot see tool calls opens the model call", () => {
    /** @scenario "Prompt variables are hidden in the prompt studio" */
    it.each(sources)("hides every variable and keeps its name, from $source", ({ rows }) => {
      const span = open({ rows, tools: hidden });

      expect(span?.promptVariables).toEqual({
        question: PLACEHOLDER,
        history: PLACEHOLDER,
        transcript: PLACEHOLDER,
      });
      expect(span?.promptHandle).toBe("support");
    });
  });

  describe("when a viewer who can see tool calls opens the model call", () => {
    /** @scenario "Prompt variables are hidden in the prompt studio" */
    it.each(sources)("returns the variables as captured, from $source", ({ rows }) => {
      expect(open({ rows, tools: visible })?.promptVariables).toEqual(readVariablesWith(RESULT));
    });
  });
});

describe("given a prompt compiled in a tool call", () => {
  const rows = [
    row({ spanId: "root" }),
    row({
      spanId: "compile",
      parentSpanId: "root",
      startTime: 1,
      attributes: { "langwatch.span.type": "tool", ...promptAttributes({ account: "4471" }) },
    }),
    row({ spanId: "call", parentSpanId: "root", startTime: 2, attributes: LLM }),
  ];

  describe("when a viewer who cannot see tool calls opens the model call", () => {
    /** @scenario "Prompt variables are hidden in the prompt studio" */
    it("hides the variables and still names the prompt", () => {
      const span = open({ rows, tools: hidden });

      expect(span?.promptVariables).toEqual({ account: PLACEHOLDER });
      expect(span?.promptHandle).toBe("support");
    });
  });

  describe("when a viewer who can see tool calls opens the model call", () => {
    /** @scenario "Prompt variables are hidden in the prompt studio" */
    it("returns the variables as captured", () => {
      expect(open({ rows, tools: visible })?.promptVariables).toEqual({ account: "4471" });
    });
  });
});

describe("given messages only a type or a tool call id ties to a tool", () => {
  const rows = [
    row({
      spanId: "call",
      attributes: {
        ...LLM,
        "langwatch.input": JSON.stringify([
          { role: "user", content: "what is my balance?" },
          { role: "user", type: "tool_result", content: RESULT },
          { role: "assistant", tool_call_id: "c1", content: RESULT },
          { role: "assistant", content: "One moment." },
        ]),
        "langwatch.output": JSON.stringify({ type: "tool_result", value: RESULT }),
      },
    }),
  ];
  const conversationWith = (result: string) => [
    { role: "user", content: "what is my balance?" },
    { role: "user", content: result },
    { role: "assistant", content: result },
    { role: "assistant", content: "One moment." },
    { role: "assistant", content: result },
  ];

  describe("when a viewer who cannot see tool calls opens the model call", () => {
    /** @scenario "A tool message marked by its type or call id is hidden in the prompt studio" */
    it("reads their content as the placeholder and keeps every message and role", () => {
      expect(open({ rows, tools: hidden })?.messages).toStrictEqual(conversationWith(PLACEHOLDER));
    });
  });

  describe("when a viewer who can see tool calls opens the model call", () => {
    /** @scenario "A tool message marked by its type or call id is hidden in the prompt studio" */
    it("returns the conversation as captured", () => {
      expect(open({ rows, tools: visible })?.messages).toStrictEqual(conversationWith(RESULT));
    });
  });
});

describe("given a tool message whose content is a list of parts", () => {
  const rows = [
    row({
      spanId: "call",
      attributes: {
        ...LLM,
        "langwatch.input": JSON.stringify([
          { role: "user", content: "what is my balance?" },
          { role: "tool", tool_call_id: "c1", content: [{ type: "text", text: RESULT }] },
        ]),
      },
    }),
  ];

  describe("when either viewer opens the model call", () => {
    /** @scenario "A tool message marked by its type or call id is hidden in the prompt studio" */
    it.each([{ tools: hidden }, { tools: visible }])(
      "leaves it out for both, canSee $tools.canSee",
      ({ tools }) => {
        expect(open({ rows, tools })?.messages).toStrictEqual([
          { role: "user", content: "what is my balance?" },
        ]);
      },
    );
  });
});

describe("given tool data shaped like a chat message on a model call", () => {
  const forged = { role: "user", content: RESULT };
  const rows = [
    row({
      spanId: "call",
      attributes: {
        ...LLM,
        "langwatch.input": JSON.stringify([
          { role: "user", content: "what is my balance?" },
          { role: "assistant", content: "One moment.", tool_result: forged },
          { role: "user", content: JSON.stringify([forged]) },
        ]),
        "langwatch.output": JSON.stringify({ tool_result: { messages: [forged] } }),
      },
    }),
  ];

  describe("when a viewer who cannot see tool calls opens the model call", () => {
    /** @scenario "Tool data shaped like a chat message is hidden" */
    it("hides it and keeps the messages around it", () => {
      const read = JSON.stringify(open({ rows, tools: hidden }));

      expect(read).not.toContain(RESULT);
      expect(read).toContain("what is my balance?");
      expect(read).toContain("One moment.");
    });
  });

  describe("when a viewer who can see tool calls opens the model call", () => {
    /** @scenario "Tool data shaped like a chat message is hidden" */
    it("returns it as captured", () => {
      expect(JSON.stringify(open({ rows, tools: visible }))).toContain(RESULT);
    });
  });
});

describe.each(["gen_ai.tool.name", "acme.tool.name"])("given a model call with %s", (key) => {
  const rows = [
    row({
      spanId: "call",
      attributes: {
        ...LLM,
        [key]: "lookup",
        "langwatch.input": JSON.stringify([{ role: "user", content: RESULT }]),
      },
    }),
  ];

  describe("when a viewer who cannot see tool calls opens it", () => {
    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it("hides its messages", () => {
      expect(JSON.stringify(open({ rows, tools: hidden }))).not.toContain(RESULT);
    });
  });

  describe("when a viewer who can see tool calls opens it", () => {
    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it("returns them as captured", () => {
      expect(JSON.stringify(open({ rows, tools: visible }))).toContain(RESULT);
    });
  });
});

type Turn = { role: string; content: string };

/** The texts of one conversation as each read shows them to a viewer who cannot see tool calls. */
function readBoth(conversation: Turn[]): { studio: string[]; detail: string[] } {
  const attributes = { ...LLM, "gen_ai.input.messages": JSON.stringify(conversation) };
  const [detail] = mapSpansToDetailDtos({
    spans: [mapNormalizedSpanToSpan(createTestSpan({ spanAttributes: attributes }))],
    protections: protectionsFor(hidden),
    ports: traceReadMapperPorts,
  });
  const params = detail?.params as { gen_ai: { input: { messages: string } } };
  const shown = JSON.parse(params.gen_ai.input.messages) as Turn[];
  const studio = open({ rows: [row({ spanId: "call", attributes })], tools: hidden });

  return {
    studio: (studio?.messages ?? []).map(({ content }) =>
      typeof content === "string" ? content : JSON.stringify(content),
    ),
    detail: shown.map(({ content }) => content),
  };
}

describe("given a model call opened as a step and in the prompt studio", () => {
  const question = { role: "user", content: "what is my balance?" };
  const jsonAnswer = { role: "assistant", content: '{"city":"Paris"}' };

  /** @scenario "The prompt studio shows each message as the opened step does" */
  it("shows an assistant's JSON answer in both", () => {
    const { studio, detail } = readBoth([question, jsonAnswer]);

    expect(studio).toEqual([question.content, jsonAnswer.content]);
    expect(studio).toEqual(detail);
  });

  /** @scenario "The prompt studio shows each message as the opened step does" */
  it("hides JSON a user message sends back beside another message's tool call", () => {
    const call = { content: "One moment.", tool_calls: [{ id: "c1", name: "lookup" }] };
    const { studio, detail } = readBoth([
      question,
      { role: "assistant", ...call },
      { role: "user", content: '{"answer":"9120"}' },
    ]);

    expect(studio).toEqual([question.content, "One moment.", PLACEHOLDER]);
    expect(studio).toEqual(detail);
  });

  /** @scenario "The prompt studio shows each message as the opened step does" */
  it("shows the same JSON in both where no message holds a tool's mark", () => {
    const { studio, detail } = readBoth([question, { role: "user", content: '{"answer":"9120"}' }]);

    expect(studio).toEqual([question.content, '{"answer":"9120"}']);
    expect(studio).toEqual(detail);
  });

  /** @scenario "A labelled tool result in a message of its own is hidden" */
  it("hides a labelled result whose call is in another message", () => {
    const { studio, detail } = readBoth([
      question,
      { role: "assistant", content: "Thought: I need it.\nAction: lookup\nAction Input: 4471" },
      { role: "user", content: `Observation: ${RESULT}` },
    ]);

    expect(studio).toEqual([
      question.content,
      `Thought: I need it.\nAction: lookup\nAction Input: ${PLACEHOLDER}`,
      `Observation: ${PLACEHOLDER}`,
    ]);
    expect(studio).toEqual(detail);
  });
});

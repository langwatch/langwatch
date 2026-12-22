/**
 * The agent frameworks whose tool calls every trace read hides, each in the shape it records.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import {
  baseSpanSchema,
  type CategoryVisibility,
  type Protections,
  type Span,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { mapSpansToDetailDtos } from "../../../../rules/trace-read-mappers.rules.ts";
import { applySpanProtections } from "../trace-read-redaction.rules.ts";
import { hideToolTurns } from "../trace-tool-turn-redaction.rules.ts";

const SECRET = "SECRET-4471";
const P = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function viewerWith(tools: CategoryVisibility, overrides: Partial<Protections> = {}): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
    ...overrides,
  };
}

function spanWith(params: Record<string, unknown>): Span {
  return baseSpanSchema.parse({
    span_id: "agent-span",
    trace_id: "trace-1",
    type: "agent",
    name: "assistant",
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    params,
  });
}

const read = (span: Span, protections: Protections): Span =>
  applySpanProtections({ span, protections, redactions: new Set() });

const DSPY_SECTIONS = [
  "[[ ## thought_0 ## ]]\nI should search.",
  "[[ ## tool_name_0 ## ]]\nsearch",
  `[[ ## tool_args_0 ## ]]\n{"q": "${SECRET}"}`,
  `[[ ## observation_0 ## ]]\nfound ${SECRET}\n\nand ${SECRET}`,
  "[[ ## next_tool_name ## ]]\nsearch",
  `[[ ## next_tool_args ## ]]\n{"q": "${SECRET}"}`,
  "[[ ## completed ## ]]",
].join("\n\n");

/** Each framework, the attributes its span holds, and what the reader outside still sees. */
const FRAMEWORKS: [string, Record<string, unknown>, Record<string, unknown>][] = [
  [
    "a DSPy ReAct trajectory",
    {
      state: {
        trajectory: {
          thought_0: "I should search.",
          tool_name_0: "search",
          tool_args_0: { q: SECRET },
          observation_0: SECRET,
        },
        next_tool_args: { q: SECRET },
      },
    },
    {
      state: {
        trajectory: {
          thought_0: "I should search.",
          tool_name_0: "search",
          tool_args_0: P,
          observation_0: P,
        },
        next_tool_args: P,
      },
    },
  ],
  [
    "a DSPy ReAct prompt's sections",
    { prompt: DSPY_SECTIONS },
    {
      prompt: [
        "[[ ## thought_0 ## ]]\nI should search.",
        "[[ ## tool_name_0 ## ]]\nsearch",
        `[[ ## tool_args_0 ## ]]\n${P}`,
        `[[ ## observation_0 ## ]]\n${P}`,
        "[[ ## next_tool_name ## ]]\nsearch",
        `[[ ## next_tool_args ## ]]\n${P}`,
        "[[ ## completed ## ]]",
      ].join("\n\n"),
    },
  ],
  [
    "Pydantic AI's request parameters",
    {
      model_request_parameters: JSON.stringify({
        function_tools: [
          { name: "search", description: SECRET, parameters_json_schema: { title: SECRET } },
        ],
        output_tools: [{ name: "answer", description: SECRET }],
        builtin_tools: [{ name: "web_search", user_location: SECRET }],
        allow_text_output: true,
      }),
    },
    {
      model_request_parameters: JSON.stringify({
        function_tools: [{ name: "search", description: P, parameters_json_schema: P }],
        output_tools: [{ name: "answer", description: P }],
        builtin_tools: [{ name: "web_search", user_location: P }],
        allow_text_output: true,
      }),
    },
  ],
  [
    "a LlamaIndex tool selection",
    { selection: { tool_name: "search", tool_kwargs: { q: SECRET }, tool_id: "call_1" } },
    { selection: { tool_name: "search", tool_kwargs: P, tool_id: "call_1" } },
  ],
  [
    "a LangChain agent action",
    {
      step: {
        tool: "search",
        tool_input: { q: SECRET },
        log: `Invoking: \`search\` with \`{'q': '${SECRET}'}\``,
        type: "AgentActionMessageLog",
        message_log: [{ type: "AIMessageChunk", content: SECRET }],
      },
    },
    {
      step: {
        tool: "search",
        tool_input: P,
        log: P,
        type: "AgentActionMessageLog",
        message_log: P,
      },
    },
  ],
  [
    "the calls smolagents prints",
    {
      message: `Searching.\nCalling tools:\n[{'id': 'call_1', 'type': 'function', 'function': {'name': 'search', 'arguments': {'q': '${SECRET}'}}}]\nDone.`,
    },
    {
      message: `Searching.\nCalling tools:\n${JSON.stringify([
        { id: "call_1", type: "function", function: { name: "search", arguments: P } },
      ])}\nDone.`,
    },
  ],
  [
    "the Claude Agent SDK's content blocks",
    {
      reply: {
        content: [
          { text: "Checking." },
          { id: "toolu_1", name: "search", input: { q: SECRET } },
          { tool_use_id: "toolu_1", content: SECRET },
        ],
      },
    },
    {
      reply: {
        content: [
          { text: "Checking." },
          { id: "toolu_1", name: "search", input: P },
          { tool_use_id: "toolu_1", content: P },
        ],
      },
    },
  ],
  [
    "the Claude Agent SDK's printed blocks",
    {
      call: `ToolUseBlock(id='toolu_1', name='search', input={'q': '${SECRET}'})`,
      result: `ToolResultBlock(tool_use_id='toolu_1', content='${SECRET}', is_error=None)`,
      reply: `[TextBlock(text='Checking.'), ToolUseBlock(id='toolu_1', name='search', input={'q': '${SECRET}'})]`,
    },
    {
      call: JSON.stringify({ ToolUseBlock: { id: "toolu_1", name: "search", input: P } }),
      result: JSON.stringify({
        ToolResultBlock: { tool_use_id: "toolu_1", content: P, is_error: null },
      }),
      reply: JSON.stringify([
        { TextBlock: { text: "Checking." } },
        { ToolUseBlock: { id: "toolu_1", name: "search", input: P } },
      ]),
    },
  ],
  [
    "Vercel AI's tool-call attributes",
    {
      ai: {
        toolCall: { name: "search", id: "call_1", args: { q: SECRET }, result: { hit: SECRET } },
      },
    },
    { ai: { toolCall: { name: "search", id: "call_1", args: P, result: P } } },
  ],
];

describe.each(FRAMEWORKS)("given a span that recorded %s", (_framework, captured, shown) => {
  /** @scenario "A supported framework's tool calls are hidden" */
  it("hides everything but the tool's identity from a viewer who cannot see tool calls", () => {
    const { params } = read(spanWith(captured), viewerWith(hidden));

    expect(params).toEqual(shown);
    expect(JSON.stringify(params)).not.toContain(SECRET);
  });

  /** @scenario "A supported framework's tool calls are hidden" */
  it("shows the same in the drawer, whose second pass changes nothing more", () => {
    const [detail] = mapSpansToDetailDtos({
      spans: [spanWith(captured)],
      protections: viewerWith(hidden),
      ports: traceReadMapperPorts,
    });

    expect(detail?.params).toEqual(shown);
  });

  /** @scenario "A supported framework's tool calls are hidden" */
  it("shows a viewer who can see tool calls the span as captured", () => {
    expect(read(spanWith(captured), viewerWith(visible)).params).toEqual(captured);
  });
});

describe("given a tool call a framework printed where it cannot be read back", () => {
  /** @scenario "A supported framework's tool calls are hidden" */
  it.each([
    [
      "a Claude Agent SDK block inside a sentence",
      `The model sent ToolUseBlock(id='toolu_1', name='search', input={'q': '${SECRET}'}) next`,
    ],
    ["a list of calls cut short", `Calling tools:\n[{'id': 'call_1', 'function': {'q': '${SECRET}`],
    ["a cut-short definition list", `{"function_tools":[{"name":"search","description":"${SECRET}`],
    ["a trajectory printed as a dict", `{'tool_name_0': 'x', 'tool_args_0': {'q': '${SECRET}'}}`],
  ])("hides %s", (_shape, text) => {
    expect(hideToolTurns(text, P)).not.toContain(SECRET);
  });
});

describe("given content that shares a word with a framework's tool call", () => {
  /** @scenario "A supported framework's tool calls are hidden" */
  it.each([
    ["an observation with no tool beside it", { observation_0: "The sky is blue." }],
    ["a prompt section that is not a tool's", "[[ ## observation_0 ## ]]\nThe sky is blue."],
    [
      "a prompt that names the sections it wants",
      "Start with `[[ ## next_thought ## ]]`, then `[[ ## next_tool_args ## ]]`, then stop.",
    ],
    ["a workflow step", { id: "step-1", name: "Refund", input: "order 5" }],
    ["a tool named without its input", { tool: "hammer", log: "Used on Monday" }],
    ["prose about calling tools", "Calling tools: [see the docs](https://example.com)"],
  ])("keeps %s", (_shape, value) => {
    expect(hideToolTurns(value, P)).toEqual(value);
  });
});

describe("given a custom rule that hides the tool's name itself", () => {
  /** @scenario "A supported framework's tool calls are hidden" */
  it("hides the name, since only the built-in rule spares it", () => {
    const span = spanWith({ ai: { toolCall: { name: "search", id: "call_1", args: {} } } });
    const { params } = read(
      span,
      viewerWith(hidden, {
        hiddenAttributes: [{ pattern: "ai.toolCall.name", visibleTo: "no one" }],
      }),
    );

    expect(params).toEqual({
      ai: { toolCall: { name: "[REDACTED] (visible to no one)", id: "call_1", args: P } },
    });
  });
});

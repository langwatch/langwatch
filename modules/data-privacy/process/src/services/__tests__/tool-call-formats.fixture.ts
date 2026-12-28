/**
 * One made-up span per tool call format, each with a marker in the tool's arguments, one in its
 * result and one in the ordinary text beside them.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import type { OtlpSpan } from "@langwatch/otlp/trace-request";

export const ARGUMENTS_MARKER = "argsmarker";
export const RESULT_MARKER = "resultmarker";
export const TEXT_MARKER = "textmarker";

type FormatEvent = Readonly<{ name: string; attributes: Record<string, string> }>;

/** A format's span: its name, its attributes, its events, and which markers it carries. */
export type ToolCallFormat = Readonly<{
  name: string;
  spanName: string;
  attributes: Record<string, string>;
  events?: readonly FormatEvent[];
  /** False for a tool step: it carries no ordinary text beside the tool's content. */
  hasText: boolean;
  /** False for a model's answer, which holds the calls but not their results. */
  hasResult?: boolean;
}>;

const args = { query: ARGUMENTS_MARKER };
const argsJson = JSON.stringify(args);
const json = (value: unknown) => JSON.stringify(value);

const openAiMessages = [
  { role: "user", content: `ask ${TEXT_MARKER}` },
  {
    role: "assistant",
    content: null,
    tool_calls: [{ id: "c1", type: "function", function: { name: "search", arguments: argsJson } }],
  },
  { role: "tool", tool_call_id: "c1", content: RESULT_MARKER },
];

const anthropicMessages = [
  { role: "user", content: [{ type: "text", text: `ask ${TEXT_MARKER}` }] },
  {
    role: "assistant",
    content: [
      { type: "text", text: "let me look" },
      { type: "tool_use", id: "c1", name: "search", input: args },
    ],
  },
  {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "c1", content: RESULT_MARKER }],
  },
];

const anthropicHosted = [
  { role: "user", content: [{ type: "text", text: `ask ${TEXT_MARKER}` }] },
  {
    role: "assistant",
    content: [
      { type: "server_tool_use", id: "s1", name: "web_search", input: args },
      { type: "web_search_tool_result", tool_use_id: "s1", content: [{ title: RESULT_MARKER }] },
    ],
  },
];

const bedrockMessages = [
  { role: "user", content: [{ text: `ask ${TEXT_MARKER}` }] },
  { role: "assistant", content: [{ toolUse: { toolUseId: "c1", name: "search", input: args } }] },
  {
    role: "user",
    content: [{ toolResult: { toolUseId: "c1", content: [{ text: RESULT_MARKER }] } }],
  },
];

const otelParts = [
  { role: "user", parts: [{ type: "text", content: `ask ${TEXT_MARKER}` }] },
  {
    role: "assistant",
    parts: [{ type: "tool_call", id: "c1", name: "search", arguments: args }],
  },
  { role: "tool", parts: [{ type: "tool_call_response", id: "c1", response: RESULT_MARKER }] },
];

const responsesItems = [
  { role: "user", content: `ask ${TEXT_MARKER}` },
  { type: "function_call", call_id: "c1", name: "search", arguments: argsJson },
  { type: "function_call_output", call_id: "c1", output: RESULT_MARKER },
];

const geminiContents = [
  { role: "user", parts: [{ text: `ask ${TEXT_MARKER}` }] },
  { role: "model", parts: [{ functionCall: { name: "search", args } }] },
  {
    role: "user",
    parts: [{ functionResponse: { name: "search", response: { found: RESULT_MARKER } } }],
  },
];

const vercelPrompt = [
  { role: "user", content: [{ type: "text", text: `ask ${TEXT_MARKER}` }] },
  {
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: "c1", toolName: "search", input: args }],
  },
  {
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "c1", toolName: "search", output: RESULT_MARKER }],
  },
];

const vercelUiMessages = [
  { role: "user", parts: [{ type: "text", text: `ask ${TEXT_MARKER}` }] },
  {
    role: "assistant",
    parts: [
      {
        type: "tool-search",
        toolCallId: "c1",
        state: "output-available",
        input: args,
        output: RESULT_MARKER,
      },
    ],
  },
];

const langChainMessages = [
  { type: "human", content: `ask ${TEXT_MARKER}` },
  { type: "ai", content: "", tool_calls: [{ id: "c1", name: "search", args }] },
  { type: "tool", tool_call_id: "c1", content: RESULT_MARKER },
];

const llmStep = { "langwatch.span.type": "llm" };
const toolStep = { "langwatch.span.type": "tool" };

export const TOOL_CALL_FORMATS: readonly ToolCallFormat[] = [
  {
    name: "OpenAI chat messages (gen_ai.input.messages)",
    spanName: "chat",
    attributes: { "gen_ai.input.messages": json(openAiMessages) },
    hasText: true,
  },
  {
    name: "LangWatch chat_messages (langwatch.input)",
    spanName: "chat",
    attributes: { "langwatch.input": json({ type: "chat_messages", value: openAiMessages }) },
    hasText: true,
  },
  {
    name: "OpenAI chat request object (input.value)",
    spanName: "ChatCompletion",
    attributes: {
      "openinference.span.kind": "LLM",
      "input.value": json({ model: "gpt-5", messages: openAiMessages }),
    },
    hasText: true,
  },
  {
    name: "OpenAI chat response object (output.value)",
    spanName: "ChatCompletion",
    attributes: {
      "openinference.span.kind": "LLM",
      "input.value": json({ messages: [{ role: "user", content: `ask ${TEXT_MARKER}` }] }),
      "output.value": json({
        choices: [{ index: 0, message: openAiMessages[1] }],
      }),
    },
    hasText: true,
    hasResult: false,
  },
  {
    name: "OpenAI Responses item list (gen_ai.input.messages)",
    spanName: "responses",
    attributes: { "gen_ai.input.messages": json(responsesItems) },
    hasText: true,
  },
  {
    name: "OpenAI Responses request object (input.value)",
    spanName: "Response",
    attributes: {
      "openinference.span.kind": "LLM",
      "input.value": json({ model: "gpt-5", instructions: "be brief", input: responsesItems }),
    },
    hasText: true,
  },
  {
    name: "Anthropic tool_use and tool_result (gen_ai.input.messages)",
    spanName: "chat",
    attributes: { "gen_ai.input.messages": json(anthropicMessages) },
    hasText: true,
  },
  {
    name: "Anthropic request and response objects (input.value, output.value)",
    spanName: "Messages",
    attributes: {
      ...llmStep,
      "input.value": json({ model: "claude", system: "be brief", messages: anthropicMessages }),
      "output.value": json({
        role: "assistant",
        content: [
          { type: "text", text: "found it" },
          { type: "tool_use", id: "c2", name: "search", input: { again: RESULT_MARKER } },
        ],
      }),
    },
    hasText: true,
  },
  {
    name: "Anthropic hosted tools (gen_ai.output.messages)",
    spanName: "chat",
    attributes: { "gen_ai.output.messages": json(anthropicHosted) },
    hasText: true,
  },
  {
    name: "Bedrock Converse (input.value)",
    spanName: "Converse",
    attributes: { ...llmStep, "input.value": json({ modelId: "m", messages: bedrockMessages }) },
    hasText: true,
  },
  {
    name: "OpenTelemetry message parts (gen_ai.input.messages)",
    spanName: "chat",
    attributes: { "gen_ai.input.messages": json(otelParts) },
    hasText: true,
  },
  {
    name: "Gemini contents (input.value)",
    spanName: "generate_content",
    attributes: { ...llmStep, "input.value": json({ model: "gemini", contents: geminiContents }) },
    hasText: true,
  },
  {
    name: "Vercel AI SDK prompt (ai.prompt.messages)",
    spanName: "ai.generateText.doGenerate",
    attributes: { "ai.prompt.messages": json(vercelPrompt) },
    hasText: true,
  },
  {
    name: "Vercel AI SDK response tool calls (ai.response.toolCalls)",
    spanName: "ai.generateText.doGenerate",
    attributes: {
      "ai.prompt.messages": json([{ role: "user", content: `ask ${TEXT_MARKER}` }]),
      "ai.response.toolCalls": json([{ toolCallId: "c1", toolName: "search", input: argsJson }]),
      "ai.response.text": `answer ${TEXT_MARKER}`,
    },
    hasText: true,
    hasResult: false,
  },
  {
    name: "Vercel UI messages (langwatch.input)",
    spanName: "chat",
    attributes: { "langwatch.input": json({ type: "chat_messages", value: vercelUiMessages }) },
    hasText: true,
  },
  {
    name: "Vercel AI SDK v4 UI messages (langwatch.input)",
    spanName: "ai.generateText",
    attributes: {
      ...llmStep,
      "langwatch.input": json([
        { role: "user", content: `ask ${TEXT_MARKER}`, parts: [{ type: "text", text: "ask" }] },
        {
          role: "assistant",
          content: "",
          toolInvocations: [{ toolCallId: "c1", toolName: "search", args, result: RESULT_MARKER }],
          parts: [
            {
              type: "tool-invocation",
              toolInvocation: { toolCallId: "c1", toolName: "search", args, result: RESULT_MARKER },
            },
          ],
        },
      ]),
    },
    hasText: true,
  },
  {
    name: "LangChain messages (langwatch.input)",
    spanName: "ChatOpenAI",
    attributes: { ...llmStep, "langwatch.input": json(langChainMessages) },
    hasText: true,
  },
  {
    name: "Pydantic AI messages (pydantic_ai.all_messages)",
    spanName: "agent run",
    attributes: { "pydantic_ai.all_messages": json(otelParts) },
    hasText: true,
  },
  {
    name: "Messages without a role (gen_ai.input.messages)",
    spanName: "chat",
    attributes: {
      "gen_ai.input.messages": json([
        { content: `ask ${TEXT_MARKER}` },
        {
          content: "",
          tool_calls: [{ id: "c1", function: { name: "search", arguments: argsJson } }],
        },
        { role: "tool", tool_call_id: "c1", content: RESULT_MARKER },
      ]),
    },
    hasText: true,
  },
  {
    name: "Numbered input on a model step (langwatch.input.N)",
    spanName: "chat",
    attributes: {
      ...llmStep,
      "langwatch.input.0.role": "user",
      "langwatch.input.0.content": `ask ${TEXT_MARKER}`,
      "langwatch.input.1.role": "assistant",
      "langwatch.input.1.tool_calls.0.function.arguments": argsJson,
      "langwatch.input.2.role": "tool",
      "langwatch.input.2.content": RESULT_MARKER,
    },
    hasText: true,
  },
  {
    name: "OpenInference flat messages (llm.input_messages.N)",
    spanName: "ChatCompletion",
    attributes: {
      "openinference.span.kind": "LLM",
      "llm.input_messages.0.message.role": "user",
      "llm.input_messages.0.message.content": `ask ${TEXT_MARKER}`,
      "llm.input_messages.1.message.role": "assistant",
      "llm.input_messages.1.message.tool_calls.0.tool_call.function.arguments": argsJson,
      "llm.input_messages.2.message.role": "tool",
      "llm.input_messages.2.message.content": RESULT_MARKER,
    },
    hasText: true,
  },
  {
    name: "Traceloop flat messages (gen_ai.prompt.N)",
    spanName: "openai.chat",
    attributes: {
      "gen_ai.prompt.0.role": "user",
      "gen_ai.prompt.0.content": `ask ${TEXT_MARKER}`,
      "gen_ai.prompt.1.role": "assistant",
      "gen_ai.prompt.1.tool_calls.0.arguments": argsJson,
      "gen_ai.prompt.2.role": "tool",
      "gen_ai.prompt.2.content": RESULT_MARKER,
    },
    hasText: true,
  },
  {
    name: "OpenTelemetry message events (gen_ai.*.message)",
    spanName: "chat",
    attributes: {},
    events: [
      { name: "gen_ai.user.message", attributes: { content: `ask ${TEXT_MARKER}` } },
      { name: "gen_ai.assistant.message", attributes: { tool_calls: json([{ function: args }]) } },
      { name: "gen_ai.tool.message", attributes: { content: RESULT_MARKER, id: "c1" } },
    ],
    hasText: true,
  },
  {
    name: "OpenTelemetry choice event (gen_ai.choice message)",
    spanName: "chat gpt-5",
    attributes: { "gen_ai.request.model": "gpt-5" },
    events: [
      { name: "gen_ai.user.message", attributes: { content: `ask ${TEXT_MARKER}` } },
      {
        name: "gen_ai.choice",
        attributes: {
          message: json({
            role: "assistant",
            content: "looking",
            tool_calls: [{ id: "c1", function: { name: "search", arguments: argsJson } }],
          }),
        },
      },
    ],
    hasText: true,
    hasResult: false,
  },
  {
    name: "OpenTelemetry choice event without a role (gen_ai.choice message)",
    spanName: "chat gpt-5",
    attributes: {
      "gen_ai.request.model": "gpt-5",
      "gen_ai.input.messages": json([{ role: "user", content: `ask ${TEXT_MARKER}` }]),
    },
    events: [
      {
        name: "gen_ai.choice",
        attributes: {
          message: json({
            content: "looking",
            tool_calls: [{ id: "c1", function: { name: "search", arguments: argsJson } }],
          }),
        },
      },
    ],
    hasText: true,
    hasResult: false,
  },
  {
    name: "Messages on an event of its own (gen_ai.input.messages)",
    spanName: "chat",
    attributes: {},
    events: [
      { name: "app.request", attributes: { "gen_ai.input.messages": json(openAiMessages) } },
    ],
    hasText: true,
  },
  {
    name: "Strands model step events (Bedrock blocks)",
    spanName: "chat",
    attributes: { "gen_ai.operation.name": "chat" },
    events: [
      {
        name: "gen_ai.user.message",
        attributes: { content: json([{ text: `ask ${TEXT_MARKER}` }]) },
      },
      {
        name: "gen_ai.assistant.message",
        attributes: {
          content: json([{ toolUse: { toolUseId: "c1", name: "search", input: args } }]),
        },
      },
      {
        name: "gen_ai.user.message",
        attributes: {
          content: json([{ toolResult: { toolUseId: "c1", content: [{ text: RESULT_MARKER }] } }]),
        },
      },
    ],
    hasText: true,
  },
  {
    name: "Chat list on a chain step (input.value)",
    spanName: "RunnableSequence",
    attributes: { "openinference.span.kind": "CHAIN", "input.value": json(openAiMessages) },
    hasText: true,
  },
  {
    name: "LangWatch tool step (langwatch.input, langwatch.output)",
    spanName: "search",
    attributes: {
      ...toolStep,
      "langwatch.input": json({ type: "json", value: args }),
      "langwatch.output": json({ type: "text", value: RESULT_MARKER }),
    },
    hasText: false,
  },
  {
    name: "Tool step with plain input and output",
    spanName: "search",
    attributes: { ...toolStep, input: argsJson, output: RESULT_MARKER },
    hasText: false,
  },
  {
    name: "OpenInference tool step (input.value, output.value)",
    spanName: "search",
    attributes: {
      "openinference.span.kind": "TOOL",
      "tool.name": "search",
      "input.value": argsJson,
      "output.value": RESULT_MARKER,
    },
    hasText: false,
  },
  {
    name: "Traceloop tool step (traceloop.entity.*)",
    spanName: "search.tool",
    attributes: {
      "traceloop.span.kind": "tool",
      "traceloop.entity.input": argsJson,
      "traceloop.entity.output": RESULT_MARKER,
    },
    hasText: false,
  },
  {
    name: "OpenTelemetry tool step (gen_ai.tool.call.*)",
    spanName: "execute_tool search",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.call.arguments": argsJson,
      "gen_ai.tool.call.result": RESULT_MARKER,
    },
    hasText: false,
  },
  {
    name: "Vercel AI SDK tool step (ai.toolCall.*)",
    spanName: "ai.toolCall",
    attributes: {
      "ai.toolCall.name": "search",
      "ai.toolCall.args": argsJson,
      "ai.toolCall.result": RESULT_MARKER,
    },
    hasText: false,
  },
  {
    name: "Strands tool step (events)",
    spanName: "execute_tool search",
    attributes: { "gen_ai.operation.name": "execute_tool" },
    events: [
      { name: "gen_ai.tool.message", attributes: { role: "tool", content: argsJson, id: "c1" } },
      { name: "gen_ai.choice", attributes: { message: RESULT_MARKER, id: "c1" } },
    ],
    hasText: false,
  },
  {
    name: "Google ADK tool step (gcp.vertex.agent.*)",
    spanName: "execute_tool search",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gcp.vertex.agent.tool_call_args": argsJson,
      "gcp.vertex.agent.tool_response": RESULT_MARKER,
    },
    hasText: false,
  },
  {
    name: "Claude Code tool step (tool_input, tool.output)",
    spanName: "claude_code.tool",
    attributes: { tool_name: "Read", tool_input: argsJson },
    events: [{ name: "tool.output", attributes: { content: RESULT_MARKER } }],
    hasText: false,
  },
];

/** A project's own value that only looks like a tool call, under a key no convention names. */
export const OWN_DATA_MARKER = "owndatamarker";

export const OWN_DATA_SPANS: readonly ToolCallFormat[] = [
  {
    name: "Own object shaped like a tool call (langwatch.input json)",
    spanName: "lookup",
    attributes: {
      "langwatch.input": json({
        type: "json",
        value: { tool_calls: [{ name: "search", parameters: { q: OWN_DATA_MARKER } }] },
      }),
    },
    hasText: false,
  },
  {
    name: "Own object shaped like a tool call (plain input)",
    spanName: "lookup",
    attributes: {
      input: json({ tool_calls: [{ name: "search", parameters: { q: OWN_DATA_MARKER } }] }),
      "app.payload": json([{ type: "tool_use", id: "x", input: { q: OWN_DATA_MARKER } }]),
    },
    hasText: false,
  },
  {
    name: "Own list shaped like tool calls (plain input)",
    spanName: "lookup",
    attributes: {
      input: json([{ tool_calls: [{ name: "search", parameters: { q: OWN_DATA_MARKER } }] }]),
    },
    hasText: false,
  },
  {
    name: "Own list shaped like tool calls (langwatch.input json)",
    spanName: "lookup",
    attributes: {
      "langwatch.input": json({
        type: "json",
        value: [
          { id: "row-1", tool_calls: [{ name: "lookup", parameters: { q: OWN_DATA_MARKER } }] },
        ],
      }),
    },
    hasText: false,
  },
  {
    name: "Own rows with a role field (plain output)",
    spanName: "lookup",
    attributes: {
      output: json([
        { name: OWN_DATA_MARKER, role: "tool" },
        { name: "Ana", role: "user" },
      ]),
    },
    hasText: false,
  },
  {
    name: "Own value on a message event (app.meta)",
    spanName: "chat gpt-5",
    attributes: { "gen_ai.request.model": "gpt-5" },
    events: [
      {
        name: "gen_ai.choice",
        attributes: {
          "app.meta": json({
            tool_calls: [{ name: "search", parameters: { q: OWN_DATA_MARKER } }],
          }),
        },
      },
    ],
    hasText: false,
  },
  {
    name: "Own items shaped like OpenAI Responses (plain input)",
    spanName: "lookup",
    attributes: {
      input: json([{ type: "function_call", call_id: "x", arguments: OWN_DATA_MARKER }]),
    },
    hasText: false,
  },
  {
    name: "Own structured answer on a model step (output.value)",
    spanName: "chat gpt-5",
    attributes: {
      "gen_ai.request.model": "gpt-5",
      "output.value": json({ type: "function", name: "calculateTax", body: OWN_DATA_MARKER }),
    },
    hasText: false,
  },
  {
    name: "Own structured answer on a model step (gen_ai.completion)",
    spanName: "chat gpt-5",
    attributes: {
      "gen_ai.request.model": "gpt-5",
      "gen_ai.completion": json({ type: "tool", name: "hammer", price: OWN_DATA_MARKER }),
    },
    hasText: false,
  },
  {
    name: "Own tool definitions on a model step (output.value)",
    spanName: "chat gpt-5",
    attributes: {
      "gen_ai.request.model": "gpt-5",
      "output.value": json([
        { type: "function", function: { name: "f", description: OWN_DATA_MARKER } },
      ]),
    },
    hasText: false,
  },
  {
    name: "A person's JSON text in a message event (content)",
    spanName: "chat gpt-5",
    attributes: { "gen_ai.request.model": "gpt-5" },
    events: [
      {
        name: "gen_ai.user.message",
        attributes: { content: json({ type: "function", name: OWN_DATA_MARKER }) },
      },
      {
        name: "gen_ai.user.message",
        attributes: { content: json({ question: OWN_DATA_MARKER, tool_calls: [1] }) },
      },
    ],
    hasText: false,
  },
  {
    name: "Own code rows on a retriever step (output.value)",
    spanName: "code search",
    attributes: {
      "langwatch.span.type": "rag",
      "output.value": json([
        {
          type: "function",
          name: "calculateTax",
          content: `def calculateTax(): ${OWN_DATA_MARKER}`,
        },
        { type: "class", name: "Invoice", content: "class Invoice: ..." },
      ]),
      "langwatch.output": json([{ type: "function", name: "f", content: OWN_DATA_MARKER }]),
    },
    hasText: false,
  },
  {
    name: "Own daily counts with a toolInvocations number (output.value)",
    spanName: "usage report",
    attributes: {
      "langwatch.span.type": "span",
      "output.value": json([
        { type: "daily", date: "2026-12-01", toolInvocations: 42, label: OWN_DATA_MARKER },
      ]),
    },
    hasText: false,
  },
  {
    name: "A person's JSON parts in a message event (content)",
    spanName: "chat gpt-5",
    attributes: { "gen_ai.request.model": "gpt-5" },
    events: [
      {
        name: "gen_ai.user.message",
        attributes: {
          content: json([
            { type: "tool-box", name: OWN_DATA_MARKER, price: 12 },
            { type: "saw", price: 3 },
          ]),
        },
      },
    ],
    hasText: false,
  },
  {
    name: "A JSON answer in a choice event (message)",
    spanName: "chat gpt-5",
    attributes: { "gen_ai.request.model": "gpt-5" },
    events: [
      {
        name: "gen_ai.choice",
        attributes: { message: json({ question: OWN_DATA_MARKER, tool_calls: [1] }) },
      },
    ],
    hasText: false,
  },
];

const ZERO = { low: 0, high: 0 };

/** The format as an OTLP span, as ingestion receives it. */
export function spanOf(format: ToolCallFormat): OtlpSpan {
  const attributesOf = (values: Record<string, string>): OtlpSpan["attributes"] =>
    Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));

  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: format.spanName,
    kind: 1,
    startTimeUnixNano: ZERO,
    endTimeUnixNano: ZERO,
    attributes: attributesOf(format.attributes),
    events: (format.events ?? []).map((event) => ({
      name: event.name,
      timeUnixNano: ZERO,
      attributes: attributesOf(event.attributes),
      droppedAttributesCount: 0,
    })),
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

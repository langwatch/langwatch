/**
 * The tools category hides a tool call's arguments and result on the tool-call span and wherever
 * a copy of them rides along. @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { CategoryVisibility, Protections, Span, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { protectSpans } from "../../../../rules/trace-read-mappers.rules.ts";
import { applyTraceProtections } from "../trace-read-redaction.rules.ts";

const TOOL_ARGUMENTS = { account: "savings account 4471" };
const TOOL_RESULT = "The balance is 9120 euros.";
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

function toolCallSpan(type: Span["type"] = "tool"): Span {
  return {
    span_id: "tool-span",
    trace_id: "trace-1",
    type,
    name: "lookup_balance",
    input: { type: "json", value: TOOL_ARGUMENTS },
    output: { type: "text", value: TOOL_RESULT },
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    error: { has_error: true, message: "upstream timeout", stacktrace: [] },
    params: {
      gen_ai: {
        request: { model: "gpt-5" },
        tool: {
          name: "lookup_balance",
          call: { arguments: JSON.stringify(TOOL_ARGUMENTS), result: TOOL_RESULT },
        },
      },
    },
  } as Span;
}

/** The model call after the tool ran, whose conversation quotes the tool's result. */
function llmSpan(): Span {
  return {
    span_id: "llm-span",
    trace_id: "trace-1",
    type: "llm",
    input: {
      type: "chat_messages",
      value: [
        { role: "user", content: "What is my balance?" },
        { role: "tool", content: TOOL_RESULT },
      ],
    },
    output: { type: "chat_messages", value: [{ role: "assistant", content: "Here it is." }] },
    timestamps: { started_at: 2_000, finished_at: 3_000 },
  } as Span;
}

function trace(spans: Span[]): Trace {
  return {
    trace_id: "trace-1",
    project_id: "project-1",
    metadata: {},
    input: { value: "What is my balance?" },
    output: { value: TOOL_RESULT },
    timestamps: { started_at: 1_000, inserted_at: 3_000, updated_at: 3_000 },
    spans,
  };
}

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hiddenFromDave: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function protectionsFor({
  input = visible,
  output = visible,
  tools = visible,
}: Partial<Record<"input" | "output" | "tools", CategoryVisibility>>): Protections {
  return {
    canSeeCapturedInput: input.canSee,
    canSeeCapturedOutput: output.canSee,
    capturedInputVisibleTo: input.restrictVisibleTo,
    capturedOutputVisibleTo: output.restrictVisibleTo,
    contentCategories: { input, output, system: visible, tools },
  };
}

function spanById(result: Trace, spanId: string): Span | undefined {
  return result.spans?.find((span) => span.span_id === spanId);
}

describe("given dave can see input and output but not tool calls", () => {
  const toolsHidden = protectionsFor({ tools: hiddenFromDave });

  describe("when dave opens a trace with a tool span", () => {
    /** @scenario "Hidden tool calls are redacted on the tool-call span" */
    it("replaces the tool span's input and output with the audience placeholder", () => {
      const tool = spanById(
        applyTraceProtections(trace([toolCallSpan()]), toolsHidden),
        "tool-span",
      );

      expect(tool?.input).toEqual({ type: "text", value: PLACEHOLDER });
      expect(tool?.output).toEqual({ type: "text", value: PLACEHOLDER });
    });

    /** @scenario "Hidden tool calls are redacted on the tool-call span" */
    it("replaces the argument and result attributes with the same placeholder", () => {
      const tool = spanById(
        applyTraceProtections(trace([toolCallSpan()]), toolsHidden),
        "tool-span",
      );
      const call = (tool!.params as { gen_ai: { tool: { call: unknown } } }).gen_ai.tool.call;

      expect(call).toEqual({ arguments: PLACEHOLDER, result: PLACEHOLDER });
    });
  });

  describe("when the tool call is recorded on a span of another type", () => {
    /** @scenario "Hidden tool calls are redacted on the tool-call span" */
    it("still redacts the span's input and output", () => {
      const tool = spanById(
        applyTraceProtections(trace([toolCallSpan("span")]), toolsHidden),
        "tool-span",
      );

      expect(tool?.input).toEqual({ type: "text", value: PLACEHOLDER });
      expect(tool?.output).toEqual({ type: "text", value: PLACEHOLDER });
    });
  });

  describe("when a later model call quotes the tool's result", () => {
    /** @scenario "A tool result quoted in a later model call is hidden" */
    it("hides the tool turn quoted in a later model call", () => {
      const childToolSpan = { ...toolCallSpan(), parent_id: "llm-span" } as Span;
      const result = applyTraceProtections(trace([childToolSpan, llmSpan()]), toolsHidden);

      expect(spanById(result, "llm-span")?.input?.value).toEqual([
        { role: "user", content: "What is my balance?" },
        { role: "tool", content: PLACEHOLDER },
      ]);
    });
  });

  describe("when the spans are read through the span detail mappers", () => {
    /** @scenario "A tool result quoted in a later model call is hidden" */
    it("redacts the tool span and hides the tool turn on the model call", () => {
      const [tool, llm] = protectSpans({
        spans: [toolCallSpan(), llmSpan()],
        protections: toolsHidden,
        spanProtection: traceReadMapperPorts.spanProtection,
      });

      expect(tool?.input).toEqual({ type: "text", value: PLACEHOLDER });
      expect(llm?.input?.value).toEqual([
        { role: "user", content: "What is my balance?" },
        { role: "tool", content: PLACEHOLDER },
      ]);
    });
  });
});

describe("given dave can see input, output and tool calls", () => {
  describe("when dave opens a trace with a tool span", () => {
    /** @scenario "Visible tool calls are left as captured" */
    it("leaves the tool span's input, output and the trace output as captured", () => {
      const result = applyTraceProtections(trace([toolCallSpan()]), protectionsFor({}));
      const tool = spanById(result, "tool-span");

      expect(tool?.input).toEqual({ type: "json", value: TOOL_ARGUMENTS });
      expect(tool?.output).toEqual({ type: "text", value: TOOL_RESULT });
      expect(result.output).toEqual({ value: TOOL_RESULT });
    });
  });
});

describe("given dave can see tool calls but not one side of a span", () => {
  describe("when only the input is hidden", () => {
    /** @scenario "Input or output stays hidden on its own while tool calls are visible" */
    it("redacts the tool span's input and keeps its output", () => {
      const result = applyTraceProtections(
        trace([toolCallSpan()]),
        protectionsFor({ input: hiddenFromDave }),
      );
      const tool = spanById(result, "tool-span");

      expect(tool?.input).toEqual({ type: "text", value: "[REDACTED]" });
      expect(tool?.output).toEqual({ type: "text", value: TOOL_RESULT });
    });
  });

  describe("when only the output is hidden", () => {
    /** @scenario "Input or output stays hidden on its own while tool calls are visible" */
    it("redacts the tool span's output and keeps its input", () => {
      const result = applyTraceProtections(
        trace([toolCallSpan()]),
        protectionsFor({ output: hiddenFromDave }),
      );
      const tool = spanById(result, "tool-span");

      expect(tool?.input).toEqual({ type: "json", value: TOOL_ARGUMENTS });
      expect(tool?.output).toEqual({ type: "text", value: "[REDACTED]" });
    });
  });
});

describe("given dave cannot see tool calls on a tool span", () => {
  describe("when dave opens the span", () => {
    /** @scenario "Hidden tool calls are redacted on the tool-call span" */
    it("keeps the span's name, timings, status and model visible", () => {
      const tool = spanById(
        applyTraceProtections(trace([toolCallSpan()]), protectionsFor({ tools: hiddenFromDave })),
        "tool-span",
      );
      const genAi = (tool!.params as { gen_ai: { request: unknown; tool: { name: unknown } } })
        .gen_ai;

      expect(tool?.name).toBe("lookup_balance");
      expect(tool?.timestamps).toEqual({ started_at: 1_000, finished_at: 2_000 });
      expect(genAi.request).toEqual({ model: "gpt-5" });
      expect(genAi.tool.name).toBe("lookup_balance");
    });

    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("keeps that the span failed but hides the error text, which can repeat the result", () => {
      const tool = spanById(
        applyTraceProtections(trace([toolCallSpan()]), protectionsFor({ tools: hiddenFromDave })),
        "tool-span",
      );

      expect(tool?.error?.has_error).toBe(true);
      expect(JSON.stringify(tool?.error)).not.toContain("upstream timeout");
    });
  });
});

const ASSISTANT_TOOL_CALL = {
  role: "assistant",
  content: "Let me check that.",
  tool_calls: [
    {
      id: "call_1",
      type: "function",
      function: { name: "lookup_balance", arguments: JSON.stringify({ account: 4471 }) },
    },
  ],
};
const TOOL_REPLY = { role: "tool", tool_call_id: "call_1", content: "9120" };
const USER_QUESTION = { role: "user", content: "What is my balance?" };

/** A model call with no tool span beside it: the tool turns live only in its conversation. */
function llmSpanWithToolTurns(): Span {
  const input = [USER_QUESTION, ASSISTANT_TOOL_CALL, TOOL_REPLY];
  const output = [
    {
      role: "assistant",
      content: [
        { type: "text", text: "Checking." },
        { type: "tool-call", toolName: "lookup_balance", toolCallId: "call_2", input: { id: 7 } },
      ],
    },
  ];

  return {
    span_id: "llm-span",
    trace_id: "trace-1",
    type: "llm",
    input: { type: "chat_messages", value: input },
    output: { type: "chat_messages", value: output },
    timestamps: { started_at: 2_000, finished_at: 3_000 },
    params: { langwatch: { input: JSON.stringify(input) } },
  } as Span;
}

const HIDDEN_ASSISTANT_TOOL_CALL = {
  ...ASSISTANT_TOOL_CALL,
  tool_calls: [
    {
      id: "call_1",
      type: "function",
      function: { name: "lookup_balance", arguments: PLACEHOLDER },
    },
  ],
};
const HIDDEN_TOOL_REPLY = { ...TOOL_REPLY, content: PLACEHOLDER };

describe("given dave cannot see tool calls inside a model call's conversation", () => {
  const toolsHidden = protectionsFor({ tools: hiddenFromDave });

  describe("when dave opens the trace", () => {
    /** @scenario "Hidden tool calls inside model messages are redacted" */
    it("hides tool-call arguments and tool results, keeping the rest of each message", () => {
      const llm = spanById(
        applyTraceProtections(trace([llmSpanWithToolTurns()]), toolsHidden),
        "llm-span",
      );

      expect(llm?.input?.value).toEqual([
        USER_QUESTION,
        HIDDEN_ASSISTANT_TOOL_CALL,
        HIDDEN_TOOL_REPLY,
      ]);
    });

    /** @scenario "Hidden tool calls inside model messages are redacted" */
    it("hides the input of a tool-call content part", () => {
      const llm = spanById(
        applyTraceProtections(trace([llmSpanWithToolTurns()]), toolsHidden),
        "llm-span",
      );

      expect(llm?.output?.value).toEqual([
        {
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            {
              type: "tool-call",
              toolName: "lookup_balance",
              toolCallId: "call_2",
              input: PLACEHOLDER,
            },
          ],
        },
      ]);
    });

    /** @scenario "Hidden tool calls inside model messages are redacted" */
    it("hides the tool turns in the attribute that carries the conversation", () => {
      const llm = spanById(
        applyTraceProtections(trace([llmSpanWithToolTurns()]), toolsHidden),
        "llm-span",
      );
      const carried = (llm!.params as { langwatch: { input: string } }).langwatch.input;

      expect(JSON.parse(carried)).toEqual([
        USER_QUESTION,
        HIDDEN_ASSISTANT_TOOL_CALL,
        HIDDEN_TOOL_REPLY,
      ]);
    });
  });

  describe("when the spans are read through the span detail mappers", () => {
    /** @scenario "Hidden tool calls inside model messages are redacted" */
    it("hides the same tool turns", () => {
      const [llm] = protectSpans({
        spans: [llmSpanWithToolTurns()],
        protections: toolsHidden,
        spanProtection: traceReadMapperPorts.spanProtection,
      });

      expect(llm?.input?.value).toEqual([
        USER_QUESTION,
        HIDDEN_ASSISTANT_TOOL_CALL,
        HIDDEN_TOOL_REPLY,
      ]);
    });
  });
});

describe("given dave can see tool calls inside a model call's conversation", () => {
  describe("when dave opens the trace", () => {
    /** @scenario "Visible tool calls are left as captured" */
    it("leaves the conversation as captured", () => {
      const llm = spanById(
        applyTraceProtections(trace([llmSpanWithToolTurns()]), protectionsFor({})),
        "llm-span",
      );

      expect(llm?.input?.value).toEqual([USER_QUESTION, ASSISTANT_TOOL_CALL, TOOL_REPLY]);
    });
  });
});

/** A model call whose conversation carries tool turns in other providers' shapes. */
function llmSpanWithProviderToolTurns(): Span {
  return {
    span_id: "llm-span",
    trace_id: "trace-1",
    type: "llm",
    input: {
      type: "chat_messages",
      value: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            { type: "tool_use", id: "tu_1", name: "lookup_balance", input: { account: 4471 } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_1", content: "9120" }],
        },
        {
          role: "model",
          parts: [
            { functionCall: { name: "lookup_balance", args: { account: 4471 } } },
            { functionResponse: { name: "lookup_balance", response: { balance: 9120 } } },
          ],
        },
        {
          role: "assistant",
          tool_calls: [{ id: "call_9", custom: { input: "4471" }, raw: "4471" }],
        },
      ],
    },
    timestamps: { started_at: 2_000, finished_at: 3_000 },
  } as Span;
}

describe("given dave cannot see tool calls recorded in other providers' shapes", () => {
  describe("when dave opens the trace", () => {
    /** @scenario "A recognised tool turn keeps only its type, name and id" */
    it("hides every argument and result field, keeping only names and ids", () => {
      const llm = spanById(
        applyTraceProtections(
          trace([llmSpanWithProviderToolTurns()]),
          protectionsFor({ tools: hiddenFromDave }),
        ),
        "llm-span",
      );

      expect(llm?.input?.value).toEqual([
        {
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            { type: "tool_use", id: "tu_1", name: "lookup_balance", input: PLACEHOLDER },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_1", content: PLACEHOLDER }],
        },
        {
          role: PLACEHOLDER,
          parts: [
            { functionCall: { name: "lookup_balance", args: PLACEHOLDER } },
            { role: "unknown", content: PLACEHOLDER },
          ],
        },
        {
          role: "assistant",
          tool_calls: [{ id: "call_9", custom: PLACEHOLDER, raw: PLACEHOLDER }],
        },
      ]);
    });
  });
});

describe("given dave cannot see tool calls and a tool argument is a common word", () => {
  describe("when a user message elsewhere mentions the same word", () => {
    /** @scenario "A tool result quoted in a later model call is hidden" */
    it("keeps the user message and still hides the tool span", () => {
      const tool = { ...toolCallSpan(), input: { type: "json", value: { city: "Paris" } } } as Span;
      const llm = {
        ...llmSpan(),
        input: {
          type: "chat_messages",
          value: [{ role: "user", content: "What is the weather in Paris?" }],
        },
      } as Span;
      const result = applyTraceProtections(
        trace([tool, llm]),
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(spanById(result, "llm-span")?.input?.value).toEqual([
        { role: "user", content: "What is the weather in Paris?" },
      ]);
      expect(spanById(result, "tool-span")?.input).toEqual({ type: "text", value: PLACEHOLDER });
    });
  });
});

describe("given dave cannot see tool calls on a trace whose root span is a tool call", () => {
  describe("when dave opens the trace", () => {
    /** @scenario "A trace whose root is a tool call hides its input and output" */
    it("hides the trace input and output with the audience placeholder", () => {
      const result = applyTraceProtections(
        { ...trace([toolCallSpan()]), input: { value: "lookup 4471" }, output: { value: "9120" } },
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(result.input).toEqual({ value: PLACEHOLDER });
      expect(result.output).toEqual({ value: PLACEHOLDER });
    });
  });
});

describe("given dave cannot see tool calls and a tool turn's role is capitalised", () => {
  describe("when dave opens the trace", () => {
    /** @scenario "A recognised tool turn keeps only its type, name and id" */
    it("still hides the tool result", () => {
      // wrong-typed input: a capitalised role the message schema does not list
      const llm = {
        ...llmSpan(),
        input: { type: "chat_messages", value: [{ role: "Tool", content: "9120 left" }] },
      } as unknown as Span;
      const result = applyTraceProtections(trace([llm]), protectionsFor({ tools: hiddenFromDave }));

      expect(spanById(result, "llm-span")?.input?.value).toEqual([
        { role: "Tool", content: PLACEHOLDER },
      ]);
    });
  });
});

describe("given dave cannot see tool calls and the user typed what the tool was asked", () => {
  describe.each([
    ["a search tool", { query: "What is our refund policy?" }, "What is our refund policy?"],
    ["a weather tool", { city: "San Francisco" }, "What is the weather in San Francisco?"],
  ])("when %s was called with the user's words", (_tool, args, userText) => {
    /** @scenario "A user's own words are not hidden because a tool was asked the same thing" */
    it("keeps the user's input and the model's answer visible", () => {
      const childTool = {
        ...toolCallSpan(),
        parent_id: "llm-span",
        input: { type: "json", value: args },
        output: { type: "text", value: "Refunds are accepted within 30 days." },
      } as Span;
      const llm = {
        ...llmSpan(),
        input: { type: "chat_messages", value: [{ role: "user", content: userText }] },
        output: {
          type: "chat_messages",
          value: [{ role: "assistant", content: "Refunds are accepted within 30 days." }],
        },
      } as Span;
      const result = applyTraceProtections(
        {
          ...trace([childTool, llm]),
          input: { value: userText },
          output: { value: "Refunds are accepted within 30 days." },
        },
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(result.input).toEqual({ value: userText });
      expect(result.output).toEqual({ value: "Refunds are accepted within 30 days." });
      expect(spanById(result, "llm-span")?.input?.value).toEqual([
        { role: "user", content: userText },
      ]);
    });
  });
});

describe("given dave cannot see tool calls and a trace's text is shown by one of its spans", () => {
  const traceSaying = (text: string): Trace => ({
    ...trace([{ ...toolCallSpan(), parent_id: "llm-span" } as Span, llmSpan()]),
    input: { value: text },
    output: { value: text },
  });

  describe("when dave opens the trace with its spans", () => {
    /** @scenario "A trace's own text is shown only where one of its spans still shows it" */
    it.each([
      ["keeps a text a message still shows", "What is my balance?", "What is my balance?"],
      ["hides a text only the tool returned", TOOL_RESULT, PLACEHOLDER],
      ["hides a text no span shows", "Balance: 9120", PLACEHOLDER],
    ])("%s", (_does, text, shown) => {
      const result = applyTraceProtections(
        traceSaying(text),
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(result.input).toEqual({ value: shown });
      expect(result.output).toEqual({ value: shown });
    });
  });

  describe("when dave reads the trace without its spans", () => {
    /** @scenario "A trace's own text is shown only where one of its spans still shows it" */
    it("hides both sides", () => {
      const result = applyTraceProtections(
        { ...traceSaying("What is my balance?"), spans: undefined } as Trace,
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(result.input).toEqual({ value: PLACEHOLDER });
      expect(result.output).toEqual({ value: PLACEHOLDER });
    });
  });
});

describe("given dave cannot see tool calls and a tool call failed", () => {
  const toolsHidden = protectionsFor({ tools: hiddenFromDave });
  const failedTrace = (spans: Span[] | undefined): Trace =>
    ({
      ...trace(spans ?? []),
      spans,
      error: { has_error: true, message: "upstream timeout", stacktrace: ["at lookup"] },
    }) as Trace;

  describe("when the trace's error repeats the tool span's error", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("keeps that the trace failed and hides the error text", () => {
      const result = applyTraceProtections(failedTrace([toolCallSpan()]), toolsHidden);

      expect(result.error?.has_error).toBe(true);
      expect(JSON.stringify(result.error)).not.toContain("upstream timeout");
      expect(JSON.stringify(result.error)).not.toContain("at lookup");
    });
  });

  describe("when the trace is read without its spans", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("hides the error text, since it may come from a tool call", () => {
      const result = applyTraceProtections(failedTrace(undefined), toolsHidden);

      expect(JSON.stringify(result.error)).not.toContain("upstream timeout");
    });
  });

  describe("when the trace has no tool call and a model call failed", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("hides the error text all the same", () => {
      const failedLlm = {
        ...llmSpan(),
        error: { has_error: true, message: "upstream timeout", stacktrace: [] },
      } as Span;
      const result = applyTraceProtections(failedTrace([failedLlm]), toolsHidden);

      expect(result.error).toEqual({ has_error: true, message: PLACEHOLDER, stacktrace: [] });
    });
  });

  describe("when the tool span recorded an exception without an error status", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("still hides the trace's error text", () => {
      const tool = {
        ...toolCallSpan(),
        error: null,
        params: { ...toolCallSpan().params, exception: { message: "upstream timeout" } },
      } as Span;
      const result = applyTraceProtections(failedTrace([tool, llmSpan()]), toolsHidden);

      expect(JSON.stringify(result.error)).not.toContain("upstream timeout");
    });
  });

  describe("when the tool span records the error as exception attributes", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("hides the exception and error message attributes", () => {
      const tool = {
        ...toolCallSpan(),
        params: {
          ...toolCallSpan().params,
          exception: { message: "acct 4471 missing", stacktrace: "at lookup", type: "KeyError" },
          error: { message: "acct 4471 missing" },
        },
      } as Span;
      const result = spanById(applyTraceProtections(trace([tool]), toolsHidden), "tool-span");

      expect(JSON.stringify(result?.params)).not.toMatch(/4471|at lookup/);
    });
  });
});

const COMMAND = "cat /srv/ledger/acct-4471.csv";

/** A coding agent's tool span: its command and file sit under keys that do not name a tool. */
function commandToolSpan(overrides: Partial<Span> = {}): Span {
  return {
    span_id: "command-span",
    trace_id: "trace-1",
    parent_id: "agent-span",
    type: "tool",
    name: "claude_code.tool",
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    params: {
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      full_command: COMMAND,
      file_path: "/srv/ledger/acct-4471.csv",
      statement: { sql: "select * from ledger where acct = 4471" },
      duration_ms: 420,
      success: "true",
      result_tokens: 12,
      session: { id: "sess-1" },
      gen_ai: { usage: { input_tokens: 3 }, tool: { description: "Reads acct 4471" } },
      langwatch: { span: { type: "tool" }, privacy: { dropped: "output" } },
      service: { name: "agent-service" },
    },
    ...overrides,
  } as Span;
}

/** The agent span above the tool: it fails with the tool's own error text. */
function agentSpan(overrides: Partial<Span> = {}): Span {
  return {
    span_id: "agent-span",
    trace_id: "trace-1",
    type: "agent",
    name: "assistant",
    timestamps: { started_at: 500, finished_at: 2_500 },
    error: {
      has_error: true,
      message: "lookup failed: acct 4471 missing",
      stacktrace: ["at lookup(acct=4471)"],
    },
    params: {
      exception: { message: "acct 4471 missing", stacktrace: "at lookup(acct=4471)" },
      error: { message: "acct 4471 missing", type: "KeyError" },
      full_command: "assistant --mode support",
      release: { channel: "beta" },
    },
    ...overrides,
  } as Span;
}

describe("given a tool span whose arguments sit under keys that do not name a tool", () => {
  const toolsHidden = protectionsFor({ tools: hiddenFromDave });

  describe("when dave, who cannot see tool calls, opens the trace", () => {
    /** @scenario "A span keeps only the attributes that carry no content" */
    it("hides every value but the ones that carry no content", () => {
      const tool = spanById(
        applyTraceProtections(trace([agentSpan(), commandToolSpan()]), toolsHidden),
        "command-span",
      );

      expect(tool?.params).toEqual({
        tool_name: "Bash",
        tool_use_id: "toolu_1",
        full_command: PLACEHOLDER,
        file_path: PLACEHOLDER,
        statement: PLACEHOLDER,
        duration_ms: 420,
        success: "true",
        result_tokens: 12,
        session: { id: "sess-1" },
        gen_ai: { usage: { input_tokens: 3 }, tool: { description: PLACEHOLDER } },
        langwatch: { span: { type: "tool" }, privacy: { dropped: "output" } },
        service: { name: "agent-service" },
      });
    });

    /** @scenario "A span keeps only the attributes that carry no content" */
    it.each(["claude_code.tool.execution", "claude_code.tool.blocked_on_user"])(
      "hides the command a %s phase repeats, though it is not typed as a tool",
      (name) => {
        const [phase] = protectSpans({
          spans: [
            commandToolSpan({
              type: "span",
              name,
              params: { tool_name: "Bash", full_command: COMMAND },
              output: { type: "text", value: "acct 4471 holds 9120" },
            } as Partial<Span>),
          ],
          protections: toolsHidden,
          spanProtection: traceReadMapperPorts.spanProtection,
        });

        expect(phase?.params).toEqual({ tool_name: "Bash", full_command: PLACEHOLDER });
        expect(phase?.output).toEqual({ type: "text", value: PLACEHOLDER });
      },
    );

    /** @scenario "A span keeps only the attributes that carry no content" */
    it("hides the custom attributes of a span that is not a tool call too", () => {
      const agent = spanById(
        applyTraceProtections(trace([agentSpan(), commandToolSpan()]), toolsHidden),
        "agent-span",
      );

      expect(agent?.params).toMatchObject({
        full_command: PLACEHOLDER,
        release: PLACEHOLDER,
      });
    });
  });

  describe("when a viewer who can see tool calls opens the trace", () => {
    /** @scenario "A span keeps only the attributes that carry no content" */
    it("reads every attribute as captured", () => {
      const tool = spanById(
        applyTraceProtections(trace([commandToolSpan()]), protectionsFor({})),
        "command-span",
      );

      expect(tool?.params).toEqual(commandToolSpan().params);
    });
  });
});

describe("given a span that repeats the error of the tool that failed under it", () => {
  const toolsHidden = protectionsFor({ tools: hiddenFromDave });

  describe("when dave, who cannot see tool calls, opens the trace", () => {
    /** @scenario "A failed span's error text is hidden whatever its type" */
    it("hides the error text and exception attributes, keeping that the span failed", () => {
      const agent = spanById(
        applyTraceProtections(trace([agentSpan(), commandToolSpan()]), toolsHidden),
        "agent-span",
      );

      expect(agent?.error).toEqual({ has_error: true, message: PLACEHOLDER, stacktrace: [] });
      expect(agent?.params).toMatchObject({
        exception: { message: PLACEHOLDER, stacktrace: PLACEHOLDER },
        error: { message: PLACEHOLDER, type: "KeyError" },
      });
    });

    /** @scenario "A failed span's error text is hidden whatever its type" */
    it("hides the error text when the read holds only part of the trace", () => {
      const [agent] = protectSpans({
        spans: [agentSpan()],
        protections: toolsHidden,
        spanProtection: traceReadMapperPorts.spanProtection,
      });
      const alone = traceReadMapperPorts.spanProtection.applySpanProtections({
        span: agentSpan(),
        protections: toolsHidden,
        redactions: new Set(),
      });

      expect(JSON.stringify([agent, alone])).not.toContain("4471");
    });

    /** @scenario "A failed span's error text is hidden whatever its type" */
    it("hides the error text of a trace with no tool call too", () => {
      const agent = spanById(
        applyTraceProtections(trace([agentSpan(), llmSpan()]), toolsHidden),
        "agent-span",
      );

      expect(agent?.error).toEqual({ has_error: true, message: PLACEHOLDER, stacktrace: [] });
      expect(JSON.stringify(agent?.params)).not.toContain("4471");
    });
  });

  describe("when a viewer who can see tool calls opens the trace", () => {
    /** @scenario "A failed span's error text is hidden whatever its type" */
    it("reads the error as captured", () => {
      const agent = spanById(
        applyTraceProtections(trace([agentSpan(), commandToolSpan()]), protectionsFor({})),
        "agent-span",
      );

      expect(agent?.error).toEqual(agentSpan().error);
      expect(agent?.params).toEqual(agentSpan().params);
    });
  });
});

const INPUT_REFS = "langwatch.reserved.media_refs.input";
const OUTPUT_REFS = "langwatch.reserved.media_refs.output";
const USER_IMAGE = { kind: "image", url: "/api/files/project-1/question", role: "user" };
const TOOL_IMAGE = { kind: "image", url: "/api/files/project-1/statement", role: "user" };
const TOOL_ROLE_IMAGE = { kind: "image", url: "/api/files/project-1/scan", role: "tool" };
const REPLY_IMAGE = { kind: "image", url: "/api/files/project-1/reply", role: "assistant" };

/** The refs a trace's metadata still holds for one side of its content. */
function shownRefs(metadata: Trace["metadata"], key: string): unknown {
  const serialized = metadata[key];
  if (typeof serialized !== "string") throw new Error(`no media refs under ${key}`);

  return JSON.parse(serialized);
}

/**
 * The user's own image, linked in their text, then a tool's image inside another user message, as
 * Anthropic records it. The reply holds its image as a part.
 */
function traceWithMedia(spans: "with spans" | "without spans" = "with spans"): Trace {
  const llm: Span = {
    ...llmSpan(),
    input: {
      type: "json",
      value: [
        { role: "user", content: `What does ${USER_IMAGE.url} show?` },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_1",
              content: [{ type: "image", source: { type: "url", url: TOOL_IMAGE.url } }],
            },
          ],
        },
        { role: "tool", content: [{ type: "image_url", image_url: { url: TOOL_ROLE_IMAGE.url } }] },
      ],
    },
    output: {
      type: "json",
      value: [
        {
          role: "assistant",
          content: [{ type: "image_url", image_url: { url: REPLY_IMAGE.url } }],
        },
      ],
    },
  };

  return {
    ...trace([llm]),
    ...(spans === "without spans" ? { spans: undefined } : {}),
    metadata: {
      user_id: "ana",
      [INPUT_REFS]: JSON.stringify([USER_IMAGE, TOOL_IMAGE, TOOL_ROLE_IMAGE]),
      [OUTPUT_REFS]: JSON.stringify([REPLY_IMAGE]),
    },
  } as Trace;
}

describe("given a trace whose metadata references an image a tool returned", () => {
  describe("when dave, who cannot see tool calls, reads it over REST", () => {
    /** @scenario "Media returned by a tool is not referenced" */
    it("leaves out the tool's images and image parts, keeping one the shown text links", () => {
      const { metadata } = applyTraceProtections(
        traceWithMedia(),
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(shownRefs(metadata, INPUT_REFS)).toEqual([USER_IMAGE]);
      expect(metadata).not.toHaveProperty([OUTPUT_REFS]);
      expect(metadata.user_id).toBe("ana");
    });

    /** @scenario "Media returned by a tool is not referenced" */
    it("leaves out every reference it cannot place when the spans were not read", () => {
      const { metadata } = applyTraceProtections(
        traceWithMedia("without spans"),
        protectionsFor({ tools: hiddenFromDave }),
      );

      expect(metadata).toEqual({ user_id: "ana" });
    });
  });

  describe("when a viewer who can see tool calls reads it over REST", () => {
    /** @scenario "Media returned by a tool is not referenced" */
    it("keeps every reference", () => {
      const captured = traceWithMedia();

      expect(applyTraceProtections(captured, protectionsFor({})).metadata).toBe(captured.metadata);
    });
  });

  describe("when a viewer who cannot see captured input reads it over REST", () => {
    /** @scenario "Media references of hidden content are left out of a trace's metadata" */
    it("leaves out the input references and keeps the output ones", () => {
      const { metadata } = applyTraceProtections(
        traceWithMedia(),
        protectionsFor({ input: hiddenFromDave }),
      );

      expect(metadata).not.toHaveProperty([INPUT_REFS]);
      expect(shownRefs(metadata, OUTPUT_REFS)).toEqual([REPLY_IMAGE]);
    });
  });
});

/**
 * The one shared tool-turn hider every trace read uses, across providers' shapes.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it, vi } from "vitest";

import { hideToolTurns } from "../trace-tool-turn-redaction.rules.ts";

const P = "[REDACTED] (visible to Admins)";
const SECRET = "SECRET-4471";
/** Hides a value as a span's own input or output, where plain text is expected. */
const hide = (value: unknown): unknown => hideToolTurns({ value, placeholder: P, place: "value" });

/** Reads of the record's keys, plus prefix comparisons, made while hiding it. */
function countKeyWork(record: Record<string, unknown>): number {
  let reads = 0;
  const counted = new Proxy(record, {
    get: (target, key) => {
      reads++;
      return Reflect.get(target, key);
    },
    has: (target, key) => {
      reads++;
      return Reflect.has(target, key);
    },
    getOwnPropertyDescriptor: (target, key) => {
      reads++;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const startsWith = vi.spyOn(String.prototype, "startsWith");
  try {
    hide(counted);
    return reads + startsWith.mock.calls.length;
  } finally {
    startsWith.mockRestore();
  }
}

/** Characters every regular expression steps over while hiding the text. */
function countScannedCharacters(text: string): number {
  const original = Reflect.get(RegExp.prototype, "exec") as (
    this: RegExp,
    input: string,
  ) => RegExpExecArray | null;
  let scanned = 0;
  const exec = vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (
    this: RegExp,
    input: string,
  ) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const match = original.call(this, input);
    scanned += (match ? match.index + match[0].length : input.length) - from;
    return match;
  });
  try {
    hide(text);
    return scanned;
  } finally {
    exec.mockRestore();
  }
}

/** The fastest of several runs for each text, taken in turns so load on the machine hits both. */
function fastestRuns(texts: readonly string[]): number[] {
  const fastest = texts.map(() => Number.POSITIVE_INFINITY);
  for (let run = 0; run < 7; run++) {
    for (const [index, text] of texts.entries()) {
      const started = performance.now();
      hide(text);
      fastest[index] = Math.min(fastest[index] ?? 0, performance.now() - started);
    }
  }

  return fastest;
}

describe("given tool turns in shapes beyond the common chat formats", () => {
  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it.each([
    [
      "Bedrock converse toolUse",
      [
        {
          role: "assistant",
          content: [{ toolUse: { toolUseId: "t1", name: "get", input: { city: SECRET } } }],
        },
      ],
    ],
    [
      "OpenAI Responses mcp_call",
      [{ type: "mcp_call", name: "n", arguments: SECRET, output: SECRET }],
    ],
    ["OpenAI code_interpreter_call", [{ type: "code_interpreter_call", code: SECRET }]],
    ["double-encoded JSON", JSON.stringify(JSON.stringify([{ role: "tool", content: SECRET }]))],
    [
      "LangChain ToolMessage repr",
      `ToolMessage(content='${SECRET}', name='x', tool_call_id='abc')`,
    ],
    ["a dict answering a tool call", [{ content: SECRET, tool_call_id: "1" }]],
    [
      "a tool-response role",
      [{ role: "tool-response", content: [{ type: "text", text: SECRET }] }],
    ],
    ["an observation role", [{ role: "observation", content: SECRET }]],
    [
      "OpenInference legacy flattened keys",
      { "llm.output_messages.0.message.function_call_arguments_json": SECRET },
    ],
    [
      "an Anthropic streaming delta",
      [{ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: SECRET } }],
    ],
    ["a Python list repr", `[{'role': 'tool', 'content': '${SECRET}'}]`],
    [
      "truncated Anthropic JSON",
      `{"type":"tool_use","id":"t1","name":"search","input":{"q":"${SECRET}`,
    ],
    [
      "truncated Vercel JSON",
      `{"type":"tool-call","toolCallId":"c1","toolName":"search","args":{"q":"${SECRET}`,
    ],
    [
      "truncated OpenAI Responses JSON",
      `{"type":"function_call","call_id":"c1","name":"search","arguments":"{\\"q\\":\\"${SECRET}`,
    ],
    [
      "an SSE body",
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"${SECRET}"}}\n\n`,
    ],
    [
      "invalid_tool_calls without a type",
      [
        {
          role: "assistant",
          content: "ok",
          invalid_tool_calls: [{ name: "x", args: SECRET, error: "bad" }],
        },
      ],
    ],
  ])("hides the arguments or result in %s", (_shape, value) => {
    expect(JSON.stringify(hide(value))).not.toContain(SECRET);
  });

  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it("keeps the tool's name and call id", () => {
    expect(hide([{ toolUse: { toolUseId: "t1", name: "get", input: { city: SECRET } } }])).toEqual([
      { toolUse: { toolUseId: "t1", name: "get", input: P } },
    ]);
  });
});

describe("given items of no known shape beside a message", () => {
  /** @scenario "Content of an unknown shape is hidden" */
  it("hides them and keeps the message, prose about tool calls included", () => {
    const message = { role: "user", content: "What does the tool_calls field mean?" };
    const hidden = { role: "unknown", content: P };

    expect(hide([{ type: "toolbar", text: "Paris" }, message, "Paris"])).toEqual([
      hidden,
      message,
      hidden,
    ]);
  });
});

describe("given a tool turn printed inside a message's text", () => {
  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it.each([
    [
      "a LangChain ToolMessage",
      `content='balance is ${SECRET}' name='lookup' tool_call_id='call_1'`,
    ],
    [
      "a LangChain AIMessage",
      `content='' additional_kwargs={'tool_calls': [{'id': 'call_1'}]} tool_calls=[{'name': 'lookup', 'args': {'acct': '${SECRET}'}}]`,
    ],
    [
      "prefixed JSON",
      `Messages: [{"role":"tool","tool_call_id":"c1","content":"secret ${SECRET}"}]`,
    ],
    [
      "an SSE body opening with an id line",
      `id: 1\ndata: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"${SECRET}"}}]}}]}\n\n`,
    ],
    [
      "an SSE body opening with a comment line",
      `: ping\ndata: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"${SECRET}"}}]}}]}\n\n`,
    ],
    [
      "an SSE body opening with an id line, naming the tool turn only by its type",
      `id: 7\ndata: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"${SECRET}`,
    ],
    [
      "prefixed Gemini JSON",
      `Output: {"parts":[{"functionCall":{"name":"x","args":{"q":"${SECRET}"}}}]}`,
    ],
    [
      "prefixed Anthropic JSON",
      `Request: [{"type":"tool_use","id":"t1","name":"x","input":{"q":"${SECRET}"}}]`,
    ],
    [
      "a LangChain AIMessage without additional_kwargs",
      `content='' tool_calls=[{'name': 'lookup', 'args': {'acct': '${SECRET}'}}]`,
    ],
    [
      "escaped JSON printed into an error message",
      `Request failed: {\\"messages\\": [{\\"role\\": \\"tool\\", \\"content\\": \\"${SECRET}\\"}]}`,
    ],
    [
      "Gemini's printed proto call",
      `candidates {\n  content {\n    parts {\n      function_call {\n        name: "lookup"\n        args { fields { key: "acct" value { string_value: "${SECRET}" } } }\n      }\n    }\n  }\n}`,
    ],
    [
      "Gemini's printed proto response",
      `parts {\n  function_response {\n    name: "lookup"\n    response { fields { key: "out" value { string_value: "${SECRET}" } } }\n  }\n}`,
    ],
  ])("hides %s", (_shape, text) => {
    expect(JSON.stringify(hide([{ role: "assistant", content: text }]))).not.toContain(SECRET);
  });
});

describe("given prose that quotes a tool keyword", () => {
  /** @scenario "A tool result quoted in a later model call is hidden" */
  it.each([
    'How do I handle "tool_use" blocks in my parser?',
    'Set "call_id": to the id you got back.',
    'The "function_call" field is deprecated.',
  ])("keeps %s visible", (text) => {
    const value = [{ role: "user", content: text }];

    expect(hide(value)).toEqual(value);
  });
});

describe("given a deeply nested captured value", () => {
  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it("hides the depths instead of overflowing the stack", () => {
    const deep = `${'{"a":'.repeat(4000)}1${"}".repeat(4000)}`;

    expect(() => hide(deep)).not.toThrow();
    expect(hide(deep)).toContain(P);
  });
});

describe("given a flattened tool argument named like an identity key", () => {
  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it("hides the record whole", () => {
    const flattened = {
      "llm.output_messages.0.message.tool_calls.0.function.name": "lookup",
      "llm.output_messages.0.message.tool_calls.0.function.arguments.name": SECRET,
      "llm.output_messages.0.message.tool_calls.0.function.arguments.id": SECRET,
      "llm.input_messages.1.role": "tool",
      "llm.input_messages.1.content.type": SECRET,
    };

    expect(hide(flattened)).toBe(P);
  });
});

describe("given tool definitions in a request", () => {
  /** @scenario "Tool definitions keep at most each definition's name" */
  it.each([
    [
      "Anthropic tools",
      { tools: [{ name: "lookup", description: SECRET, input_schema: { type: "object" } }] },
    ],
    [
      "OpenAI tools",
      {
        tools: [
          { type: "function", function: { name: "lookup", description: SECRET, parameters: {} } },
        ],
      },
    ],
    [
      "Gemini functionDeclarations",
      { tools: [{ functionDeclarations: [{ name: "lookup", description: SECRET }] }] },
    ],
    ["OpenAI legacy functions", { functions: [{ name: "lookup", description: SECRET }] }],
    [
      "OpenInference flattened tool schemas",
      { "llm.tools.0.tool.json_schema": `{"name":"lookup","description":"${SECRET}"}` },
    ],
    [
      "a serialised request body",
      JSON.stringify({
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "lookup", description: SECRET }],
      }),
    ],
  ])("hides the definition in %s", (_shape, value) => {
    expect(JSON.stringify(hide(value))).not.toContain(SECRET);
  });

  /** @scenario "Tool definitions keep at most each definition's name" */
  it("keeps each definition's name and the request's messages", () => {
    const hidden = JSON.stringify(
      hide({
        messages: [{ role: "user", content: "hi there" }],
        tools: [{ name: "lookup", description: SECRET }],
      }),
    );

    expect(hidden).toContain("lookup");
    expect(hidden).toContain("hi there");
  });

  /** @scenario "Tool definitions keep at most each definition's name" */
  it.each([
    ["flat, as the drawer and span detail read attributes", "gen_ai.tool.definitions"],
    ["unflattened, as the REST read carries span params", "gen_ai"],
  ])("hides OpenTelemetry's tool definitions whole, %s", (_shape, key) => {
    const definitions = JSON.stringify([
      { name: "lookup", description: SECRET, parameters: { type: "object" } },
    ]);
    const value = key === "gen_ai" ? { gen_ai: { tool: { definitions } } } : { [key]: definitions };

    expect(hide(value)).toBe(P);
  });
});

describe("given tool content under flat keys on a span of any type", () => {
  /** @scenario "Tool input and result keys are hidden on a span of any type" */
  it.each([
    ["CrewAI's tool_input", [{ tool_input: { name: SECRET } }]],
    ["a flat tool_output key", { tool_output: SECRET }],
    ["a flattened tool_input attribute", { "crewai.task.tool_input": SECRET }],
    ["a flattened agent step's observation", { "intermediate_steps.0.1": SECRET }],
    ["Gemini CLI's function_args", { function_args: { query: SECRET } }],
    ["a tool_parameters attribute", { tool_parameters: `{"command":"${SECRET}"}` }],
  ])("hides the value of %s", (_shape, value) => {
    expect(JSON.stringify(hide(value))).not.toContain(SECRET);
  });
});

describe("given text that leads into a printed tool turn", () => {
  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it("keeps the lines before the printed structure and hides it", () => {
    const text = `You are a helpful agent.\n\nPrevious turns:\n[\n  {"role": "tool",\n   "content": "${SECRET}"}\n]`;
    const hidden = hide(text) as string;

    expect(hidden).not.toContain(SECRET);
    expect(hidden).toContain("You are a helpful agent.");
  });

  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it.each([
    [
      "a closing bracket inside a string",
      `Log follows:\n{\n  "content": "acct ${SECRET} ]",\n  "role": "tool"\n}`,
    ],
    [
      "a closing brace inside a string",
      `Dump:\n{\n  "content": "fn() { return ${SECRET} }\\n}",\n  "role": "tool"\n}`,
    ],
    [
      "a repr printed over several lines",
      `Debug:\nToolMessage(\n    content='acct ${SECRET}',\n    tool_call_id='c1'\n)`,
    ],
    [
      "a brace inside a single-quoted value",
      `Dump:\n{\n  'content': 'acct ${SECRET} }',\n  'role': 'tool'\n}`,
    ],
    [
      "a parenthesis inside a repr value",
      `Debug:\nToolMessage(\n    content='acct ${SECRET} :)',\n    tool_call_id='c1'\n)`,
    ],
    [
      "a stray double quote in the prose before it",
      `Screen is 5" wide.\n{\n  "content": "${SECRET}",\n  "role": "tool"\n}`,
    ],
    [
      "a double quote in a later single-quoted value",
      `Dump:\n{\n  'content': 'acct ${SECRET} }',\n  'role': 'tool',\n  'note': 'he said "hi'\n}`,
    ],
    [
      "a double quote in a later repr value",
      `Debug:\nToolMessage(\n    content='acct ${SECRET} :)',\n    tool_call_id='c1',\n    name='say "x'\n)`,
    ],
    ["a dict repr cut short", `Dump:\n{\n  'content': 'acct ${SECRET} }',\n  'role': 'tool'`],
    [
      "a repr cut short",
      `Debug:\nToolMessage(\n    content='acct ${SECRET} :)',\n    tool_call_id='c1'`,
    ],
    [
      "a stray double quote before a dump cut short",
      `Screen is 5" wide.\n{\n  "content": "${SECRET}",\n  "role": "tool"`,
    ],
    [
      "Node's printed object",
      `Messages:\n[\n  { role: 'assistant', content: 'ok' },\n  { content: '${SECRET}', role: 'tool' }\n]`,
    ],
    [
      "Node's printed object keyed by call id",
      `Messages:\n[ { content: '${SECRET}', tool_call_id: 'c1' } ]`,
    ],
  ])("hides a printed turn with %s from the line where it opens", (_shape, text) => {
    const hidden = hide(text) as string;

    expect(hidden).not.toContain(SECRET);
    expect(hidden.split("\n")[0]).toBe(text.split("\n")[0]);
  });

  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it("keeps an earlier line holding a closed bracket, such as a link", () => {
    const text = `See [the docs](https://example.com) first.\nThen: {"role": "tool", "content": "${SECRET}"}`;
    const hidden = hide(text) as string;

    expect(hidden).not.toContain(SECRET);
    expect(hidden).toContain("See [the docs](https://example.com) first.");
  });

  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it.each([
    [
      "Messages:\n[\n  {\n    role: 'assistant',\n    tool_calls: [ { id: 'c1', function: { name: 'pay', arguments: '{\"acct\":\"" +
        SECRET +
        "\"}' } } ]\n  }\n]",
      "Messages:\n" + P,
    ],
    [
      "[ { role: 'assistant', tool_calls: [ { id: 'c1', function: { name: 'pay', arguments: '{\"acct\":\"" +
        SECRET +
        "\"}' } } ] } ]",
      P,
    ],
  ])("hides the call arguments in Node's printed assistant turn %#", (text, expected) => {
    expect(hide(text)).toBe(expected);
  });

  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it("hides an earlier bracketed line when the printed turn opens no bracket, failing closed", () => {
    const text = `See [docs](http://x).\nrole: 'tool', content: '${SECRET}'`;

    expect(hide(text)).toBe(P);
  });

  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it("hides an earlier line whose bracket pair holds a quote, failing closed", () => {
    const text = `Read this (see "x") first.\nThen: {"role": "tool", "content": "${SECRET}"}`;

    expect(hide(text)).not.toContain('(see "x")');
  });

  /** @scenario "A tool result quoted in a later model call is hidden" */
  it.each([
    [': a note quoting "tool_use" and "call_id" in passing'],
    ['id: 42 is the ticket that mentions "function_call" types'],
  ])("keeps prose opening like an SSE line visible: %s", (text) => {
    expect(hide(text)).toBe(text);
  });
});

describe("given a message whose role mentions tools", () => {
  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it.each(["tool", "TOOL", "tool-call", "tool_result", "toolResult", "ToolMessage", "function"])(
    "hides what the role %s says",
    (role) => {
      expect(hide({ role, bio: SECRET })).toEqual({ role, bio: P });
    },
  );

  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it("hides a record whole when its role only contains the letters of tool", () => {
    expect(hide({ role: "Tooling engineer", bio: "Builds our compilers" })).toBe(P);
  });
});

describe("given a model call with very many flattened tool messages", () => {
  /** @scenario "Hidden tool calls inside model messages are redacted" */
  it("hides them all without comparing every key with every message", () => {
    const flattened = (length: number): Record<string, unknown> =>
      Object.fromEntries(
        Array.from({ length }, (_, index) => [
          [`llm.input_messages.${index}.role`, "tool"],
          [`llm.input_messages.${index}.content`, SECRET],
        ]).flat(),
      );

    expect(JSON.stringify(hide(flattened(800)))).not.toContain(SECRET);
    // Four times the messages is 4x the work when linear and close to 16x when quadratic.
    expect(countKeyWork(flattened(800))).toBeLessThan(6 * countKeyWork(flattened(200)));
  });
});

describe("given a crafted role value with no closing quote", () => {
  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it("answers in linear time", () => {
    const crafted = (count: number): string => `x "role": "${"tool".repeat(count)}`;
    const [small = 0, large = 0] = fastestRuns([crafted(4 * 1024), crafted(16 * 1024)]);

    // Backtracking inside one exec call can only be timed: 4x when linear, 16x when quadratic.
    expect(large).toBeLessThan(9 * small);
  });
});

describe("given tool turns in the shapes agent frameworks record", () => {
  /** @scenario "Agent frameworks' tool turns are hidden" */
  it.each([
    [
      "an AutoGen call request",
      {
        source: "planner",
        type: "ToolCallRequestEvent",
        content: [{ id: "call_1", name: "lookup", arguments: `{"acct":"${SECRET}"}` }],
      },
      {
        source: P,
        type: "ToolCallRequestEvent",
        content: P,
      },
    ],
    [
      "an AutoGen call execution",
      {
        type: "ToolCallExecutionEvent",
        content: [{ call_id: "call_1", name: "lookup", content: SECRET, is_error: false }],
      },
      { type: "ToolCallExecutionEvent", content: P },
    ],
    [
      "an AutoGen result message",
      {
        type: "FunctionExecutionResultMessage",
        content: [{ call_id: "call_1", content: SECRET }],
      },
      { type: "FunctionExecutionResultMessage", content: P },
    ],
    [
      "an AutoGen model message whose content is a bare call",
      {
        type: "AssistantMessage",
        content: [{ id: "call_1", name: "lookup", arguments: SECRET }],
      },
      P,
    ],
    [
      "a Semantic Kernel call and result",
      {
        role: "assistant",
        items: [
          {
            content_type: "function_call",
            id: "c1",
            function_name: "lookup",
            plugin_name: "bank",
            arguments: { acct: SECRET },
          },
          { content_type: "function_result", id: "c1", function_name: "lookup", result: SECRET },
          { content_type: "text", text: "Checking." },
        ],
      },
      { role: "assistant", items: P },
    ],
    [
      "Gemini code execution in camel case",
      {
        role: "model",
        parts: [
          { text: "Running it." },
          { executableCode: { language: "PYTHON", code: `print("${SECRET}")` } },
          { codeExecutionResult: { outcome: "OUTCOME_OK", output: SECRET } },
        ],
      },
      {
        role: "model",
        parts: [{ text: "Running it." }, { type: "text", text: P }, { type: "text", text: P }],
      },
    ],
    [
      "Gemini code execution in snake case",
      { parts: [{ executable_code: { code: SECRET } }, { code_execution_result: SECRET }] },
      P,
    ],
    [
      "LangChain agent steps",
      {
        input: "What is my balance?",
        intermediate_steps: [
          [{ tool: "lookup", tool_input: { acct: SECRET }, log: SECRET }, { name: SECRET }],
        ],
      },
      P,
    ],
    ["an answer tied to its call only by call_id", [{ call_id: "call_1", output: SECRET }], P],
    [
      "a type in unexpected capitals",
      [{ type: "TOOLCALL", name: "lookup", body: SECRET }],
      [{ type: "TOOLCALL", name: "lookup", body: P }],
    ],
    [
      "OpenInference's parameters nested under tool",
      { tool: { name: "lookup", parameters: `{"acct":"${SECRET}"}` }, goal: "check" },
      P,
    ],
  ])("hides the content of %s", (_shape, value, expected) => {
    expect(hide(value)).toEqual(expected);
  });

  /** @scenario "Agent frameworks' tool turns are hidden" */
  it.each([
    [
      "AutoGen's printed call",
      `source='planner' content=[FunctionCall(id='call_1', arguments='{"acct":"${SECRET}"}', name='lookup')] type='ToolCallRequestEvent'`,
    ],
    [
      "AutoGen's printed result",
      `content=[FunctionExecutionResult(content='${SECRET}', name='lookup', call_id='call_1')]`,
    ],
    [
      "LangChain's printed agent step",
      `Steps: [(AgentAction(tool='lookup', tool_input='${SECRET}', log=''), 'done')]`,
    ],
    ["Gemini's printed code", `parts {\n  executable_code {\n    code: "${SECRET}"\n  }\n}`],
    ["Gemini's printed JSON", `Output: {"codeExecutionResult":{"output":"${SECRET}"}}`],
    [
      "AutoGen's result event printed over several lines",
      `Debug:\nToolCallExecutionEvent(\n    content=[\n        FunctionExecutionResult(\n            content='${SECRET}',\n            call_id='call_1'\n        )\n    ],\n    type='ToolCallExecutionEvent'\n)`,
    ],
    [
      "LangChain agent steps printed into JSON cut short",
      `{"intermediate_steps":[["tool='lookup' tool_input='${SECRET}' log=''","balance ${SECRET}`,
    ],
    [
      "Gemini code execution in JSON cut short",
      `{"parts":[{"executable_code":{"language":"PYTHON","code":"print('${SECRET}`,
    ],
    [
      "an AutoGen call request in JSON cut short",
      `{"type":"ToolCallRequestEvent","content":[{"id":"call_1","name":"lookup","arguments":"${SECRET}`,
    ],
    [
      "a Semantic Kernel result in JSON cut short",
      `{"content_type":"function_result","id":"c1","function_name":"lookup","result":"${SECRET}`,
    ],
  ])("hides %s", (_shape, text) => {
    expect(hide(text)).not.toContain(SECRET);
  });

  /** @scenario "Agent frameworks' tool turns are hidden" */
  it.each([
    ["a phone call's record", { call_id: "phone-1", duration: 42, caller: "Ana" }],
    ["a phone call's outcome", { call_id: "CA1", duration: 30, result: "answered" }],
    ["a flattened phone call", { "call.call_id": "CA1", "call.result": "answered" }],
    ["a printed phone call", 'Call log: {"call_id":"CA1","duration":30,"result":"answered"}'],
    ["a document part", { content_type: "text/markdown", text: "Our refund policy" }],
    ["an ordinary named thing", { id: "7", name: "Refund policy", description: "30 days" }],
    ["an ordinary message type", { type: "TextMessage", source: "user", content: "Hello" }],
  ])("hides %s whole, since no shape tells it from a tool's", (_shape, value) => {
    expect(hide(value)).toBe(P);
  });
});

describe("given a tool call an agent wrote as text", () => {
  /** @scenario "A tool call an agent writes as text is hidden" */
  it.each([
    [
      "an XML call",
      `Let me check.\n<function_calls>\n<invoke name="lookup"><parameter name="acct">${SECRET}</parameter></invoke>\n</function_calls>\nOne moment.`,
      `Let me check.\n${P}`,
    ],
    [
      "an XML result",
      `<function_results><result><output>${SECRET}</output></result></function_results> All done.`,
      P,
    ],
    [
      "an XML call cut short",
      `Checking.\n<function_calls>\n<invoke name="lookup"><parameter name="acct">${SECRET}`,
      `Checking.\n${P}`,
    ],
    [
      "a JSON call in tags",
      `<tool_call>{"name":"lookup","arguments":{"acct":"${SECRET}"}}</tool_call>`,
      P,
    ],
    [
      "ReAct lines",
      `Thought: I need the balance.\nAction: lookup\nAction Input: {"acct": "x",\n "pin": "${SECRET}"}\nObservation: balance ${SECRET}\nsecond line ${SECRET}\nThought: I know it now.\nFinal Answer: It is fine.`,
      `Thought: I need the balance.\nAction: lookup\nAction Input: ${P}\nObservation: ${P}\nThought: I know it now.\nFinal Answer: It is fine.`,
    ],
  ])("hides the input and result of %s, keeping the text before it", (_shape, text, expected) => {
    expect(hide(text)).toBe(expected);
    expect(hide([{ role: "assistant", content: text }])).toEqual([
      { role: "assistant", content: expected },
    ]);
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it.each([
    "Action: book the venue\nOwner: Ana\nAction Input needed from finance by Friday",
    "To do:\n- Action: call the customer\n- Owner: Ana",
    "Action 1: call the customer\nAction 2: email the invoice",
    "1. Open the app.\n2. Press Save.",
    "In short\n\n## Final Answer: refunds take five days",
    "Weekly report\nObservation: response times rose by 5%.\nRecommendation: add a server.",
    "Observation: the valve leaks.\nCorrective action: replace it.",
    "My observation is that every action counts.",
    'The prompt uses the labels "Action:", "Action Input:" and "Observation:".',
  ])("keeps prose that only uses a label: %s", (text) => {
    expect(hide(text)).toBe(text);
    expect(hide([{ role: "assistant", content: text }])).toEqual([
      { role: "assistant", content: text },
    ]);
  });

  /** @scenario "A tool call an agent writes as labelled steps is hidden" */
  it.each([
    [
      "labels on lines of their own",
      `Action:\nlookup_balance\nAction Input:\n${SECRET}\nObservation:\n${SECRET}`,
      `Action:\nlookup_balance\nAction Input: ${P}\nObservation: ${P}`,
    ],
    [
      "numbered labels",
      `Action 1: lookup\nAction Input 1: ${SECRET}\nObservation 1: ${SECRET}`,
      `Action 1: lookup\nAction Input 1: ${P}\nObservation 1: ${P}`,
    ],
    [
      "labels on one line",
      `Action: lookup Action Input: ${SECRET}`,
      `Action: lookup Action Input: ${P}`,
    ],
    [
      "a whole run on one line",
      `Thought: I need it. Action: lookup Action Input: ${SECRET} Observation: ${SECRET} Final Answer: It is fine.`,
      `Thought: I need it. Action: lookup Action Input: ${P} Observation: ${P}`,
    ],
    [
      "markdown headings",
      `### Action: lookup\n### Action Input: ${SECRET}`,
      `### Action: lookup\n### Action Input: ${P}`,
    ],
    [
      "an action and what came of it, with no input",
      `Action: lookup\nObservation: ${SECRET}\nThought: Done.`,
      `Action: lookup\nObservation: ${P}\nThought: Done.`,
    ],
    [
      "capitals, spaces and arguments beside the name",
      `ACTION 1 : Search[${SECRET}]\nOBSERVATION 1 : ${SECRET}`,
      `ACTION 1 : ${P}\nOBSERVATION 1 : ${P}`,
    ],
    [
      "a line between the name and the input",
      `Action: lookup\nfor ${SECRET}\nAction Input: ${SECRET}`,
      `Action: ${P}\nAction Input: ${P}`,
    ],
    ["an input with no action", `Action Input: ${SECRET}`, `Action Input: ${P}`],
    [
      "escaped line breaks in a string cut short",
      `"Action: lookup\\nAction Input: ${SECRET}`,
      `"Action: lookup\\nAction Input: ${P}`,
    ],
    [
      "a result that says final answer",
      `Action: lookup\nObservation: the final answer: ${SECRET}`,
      `Action: lookup\nObservation: ${P}`,
    ],
    [
      "a result that says Final Answer inside a line",
      `Action: s\nAction Input: q\nObservation: page says x. Final Answer: ${SECRET}`,
      `Action: s\nAction Input: ${P}\nObservation: ${P}`,
    ],
    [
      "an input that says Thought inside a line",
      `Action: s\nAction Input: to bob. Thought: ${SECRET}`,
      `Action: s\nAction Input: ${P}`,
    ],
    [
      "a result that says Thought after an escaped line break",
      `Action: s\nAction Input: q\nObservation: a\\nThought: ${SECRET}`,
      `Action: s\nAction Input: ${P}\nObservation: ${P}`,
    ],
    [
      "a Final Answer label in a markdown list",
      `Action: s\nAction Input: ${SECRET}\n- **Final Answer:** It is fine.`,
      `Action: s\nAction Input: ${P}\n- **Final Answer:** It is fine.`,
    ],
  ])("hides the steps written with %s", (_layout, text, expected) => {
    expect(hide(text)).toBe(expected);
    expect(hide(expected)).toBe(expected);
    expect(hide([{ role: "assistant", content: text }])).toEqual([
      { role: "assistant", content: expected },
    ]);
  });

  /** @scenario "A tool call an agent writes as labelled steps is hidden" */
  it.each([
    [
      "Action: call the client\nWe agreed on this today.\nAction Input: the client's number",
      `Action: ${P}\nAction Input: ${P}`,
    ],
    [
      "Observation: the line was busy\nAction: call again tomorrow",
      `Observation: ${P}\nAction: ${P}`,
    ],
    [
      "Action Input: this heading stands alone\nObservation: the sky is blue",
      `Action Input: ${P}\nObservation: ${P}`,
    ],
  ])("hides prose labelled just as a tool step is: %s", (text, expected) => {
    expect(hide(text)).toBe(expected);
  });

  /** @scenario "A tool call an agent writes as labelled steps is hidden" */
  it("reads many labels on one line in linear time", () => {
    const steps = (count: number): string => `Action: a Observation: ${SECRET} `.repeat(count);

    expect(hide(steps(800))).not.toContain(SECRET);
    // Four times the labels is 4x the scanning when linear and close to 16x when quadratic.
    expect(countScannedCharacters(steps(800))).toBeLessThan(6 * countScannedCharacters(steps(200)));
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it.each([
    "How do I parse <function_calls> blocks and <tool_response> tags in Python?",
    "Wrap each call in <tool_call> and </tool_call> tags.",
    "The model writes <tool_call>\nand then nothing else.",
  ])("hides text from the line that holds a tag, prose or not: %s", (text) => {
    expect(hide(text)).toBe(P);
    expect(hide(`Hello.\n${text}`)).toBe(`Hello.\n${P}`);
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it("hides a call whose tag holds the tool's name before its arguments", () => {
    const call = `search\n<arg_key>q</arg_key>\n<arg_value>${SECRET}</arg_value>\n`;

    expect(hide(`<tool_call>${call}</tool_call>`)).toBe(P);
    expect(hide(`<tool_call>${call}`)).toBe(P);
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it("hides an answer below a ReAct block unless a Final Answer label opens it", () => {
    const block = `Action: search\nAction Input: ${SECRET}\nObservation: ${SECRET}`;
    const hidden = `Action: search\nAction Input: ${P}\nObservation: ${P}`;
    const answer = "Final Answer: It is 42.\n\nAnything else?";

    expect(hide(`${block}\n\nSo the answer is 42.`)).toBe(hidden);
    expect(hide(`${block}\n\n${answer}`)).toBe(`${hidden}\n${answer}`);
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it.each([
    [
      "an input's second paragraph",
      "Action: send_email\nAction Input: Dear Ana,\n\nYour balance is 912",
      `Action: send_email\nAction Input: ${P}`,
    ],
    [
      "an observation's second paragraph",
      "Action: search\nAction Input: x\nObservation: one\n\nYour balance is 912",
      `Action: search\nAction Input: ${P}\nObservation: ${P}`,
    ],
    [
      "a question inside an observation",
      "Action: search\nAction Input: x\nObservation: FAQ\nQuestion: is it 912?\nYes, 912",
      `Action: search\nAction Input: ${P}\nObservation: ${P}`,
    ],
  ])("hides %s", (_part, text, expected) => {
    expect(hide(text)).toBe(expected);
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it("hides every paragraph of an observation the agent goes on from", () => {
    const text = `Action: search\nAction Input: x\nObservation: one\n\n${SECRET}\nThought: done`;

    expect(hide(text)).toBe(`Action: search\nAction Input: ${P}\nObservation: ${P}\nThought: done`);
  });

  /** @scenario "A tool call an agent writes as text is hidden" */
  it("reads many unclosed tags in linear time", () => {
    const unclosed = (count: number): string => "<tool_call> and ".repeat(count);

    expect(hide(unclosed(800))).toBe(P);
    // Four times the tags is 4x the scanning when linear and close to 16x when quadratic.
    expect(countScannedCharacters(unclosed(800))).toBeLessThan(
      6 * countScannedCharacters(unclosed(200)),
    );
  });
});

describe("given a tool payload that is an object with its own name and id", () => {
  const customer = { id: SECRET, name: SECRET, email: "customer@example.com", type: SECRET };

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it.each([
    [
      "a tool message's tool_result",
      { role: "tool", tool_call_id: "call_1", name: "get_customer", tool_result: customer },
      { role: "tool", tool_call_id: "call_1", name: "get_customer", tool_result: P },
    ],
    [
      "a tool message's list of results",
      { role: "tool", tool_call_id: "call_1", tool_results: [customer, customer] },
      { role: "tool", tool_call_id: "call_1", tool_results: P },
    ],
    [
      "a tool part's input, arguments and output",
      {
        type: "tool_use",
        id: "call_1",
        name: "get_customer",
        tool_input: customer,
        arguments: customer,
        output: customer,
        function_call_arguments: customer,
      },
      {
        type: "tool_use",
        id: "call_1",
        name: "get_customer",
        tool_input: P,
        arguments: P,
        output: P,
        function_call_arguments: P,
      },
    ],
  ])("hides the whole of %s", (_shape, value, expected) => {
    expect(hide(value)).toEqual(expected);
    expect(hide(JSON.stringify(value))).toBe(JSON.stringify(expected));
  });

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it.each([
    ["a tool_result outside any tool turn", { step: "lookup", tool_result: customer }],
    [
      "a flattened tool_result",
      { "step.tool_result.id": SECRET, "step.tool_result.name": SECRET, "step.name": "lookup" },
    ],
    [
      "Gemini's functionResponse",
      { functionResponse: { name: "get_customer", response: customer } },
    ],
    [
      "Bedrock's toolResult",
      { toolResult: { toolUseId: "call_1", content: [{ json: customer }] } },
    ],
    [
      "a list of results that name their calls",
      { tool_results: [{ tool_call_id: "call_1", name: "get_customer", result: customer }] },
    ],
    ["a call's parameters", { tool_call_params: customer }],
    ["a call's metadata", { function_call_metadata: customer, tool_use_context: customer }],
    ["a type that only sounds like a tool's", { ...customer, type: "customer_call" }],
    ["a role that only sounds like a tool's", { ...customer, role: "tool operator" }],
    [
      "a customer record outside a tool turn",
      { customer: { id: "cus_881", name: "Ana Example", type: "business" } },
    ],
  ])("hides %s with the record around it", (_shape, value) => {
    expect(hide(value)).toBe(P);
    expect(hide(JSON.stringify(value))).toBe(P);
  });

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it.each([
    [
      "tool_calls inside a tool turn",
      {
        role: "tool",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_customer", arguments: customer },
          },
        ],
      },
      { role: "tool", tool_calls: P },
    ],
    [
      "tool_calls of an assistant",
      {
        role: "assistant",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_customer", arguments: customer },
          },
        ],
      },
      {
        role: "assistant",
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "get_customer", arguments: P } },
        ],
      },
    ],
    [
      "a function_call",
      { role: "assistant", function_call: { id: "call_1", name: "get_customer", args: customer } },
      { role: "assistant", function_call: { id: "call_1", name: "get_customer", args: P } },
    ],
  ])("keeps a call's name and id only where a call belongs, in %s", (_shape, value, expected) => {
    expect(hide(value)).toEqual(expected);
  });
});

describe("given a tool's result with a field named like a list of calls", () => {
  const results = [
    { role: "tool", tool_call_id: "c" },
    { role: "function", name: "lookup" },
    { role: "user", tool_call_id: "c" },
    { type: "tool_result", tool_use_id: "c" },
  ];
  const keys = ["tools", "functions", "function_call", "tool_calls"];

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it.each(keys)("hides all of its %s", (key) => {
    for (const result of results) {
      const value = { ...result, [key]: [{ id: SECRET, name: SECRET }] };

      expect(hide(value)).toEqual({ ...result, [key]: P });
      expect(hide(JSON.stringify(value))).toBe(JSON.stringify({ ...result, [key]: P }));
    }
  });
});

describe("given a LangChain structured-chat action", () => {
  /** @scenario "A structured-chat action is hidden whole" */
  it.each([
    ["an object", { account: SECRET, name: SECRET }],
    ["a string", `balance of ${SECRET}`],
  ])("hides an action whose input holds %s", (_shape, input) => {
    const value = { action: "get_balance", action_input: input };

    expect(hide(value)).toBe(P);
    expect(hide([{ role: "assistant", content: JSON.stringify(value) }])).toEqual([
      { role: "assistant", content: P },
    ]);
  });

  /** @scenario "A structured-chat action is hidden whole" */
  it("hides a flattened action_input", () => {
    const value = { "output.action": "get_balance", "output.action_input.account": SECRET };

    expect(hide(value)).toBe(P);
  });

  /** @scenario "A structured-chat action is hidden whole" */
  it("hides an action printed in a fenced block after the model's thought", () => {
    const thought = "Thought: I need the balance.\nAction:\n```json\n";
    const text = `${thought}{\n  "action": "get_balance",\n  "action_input": {"account": "${SECRET}"}\n}\n\`\`\``;

    expect(hide(text)).toBe(`${thought}${P}`);
  });

  /** @scenario "A structured-chat action is hidden whole" */
  it("hides an action whose JSON was cut short", () => {
    expect(hide(`{"action": "get_balance", "action_input": {"account": "${SECRET}`)).toBe(P);
  });

  /** @scenario "A structured-chat action is hidden whole" */
  it.each([
    ["a final answer", { action: "Final Answer", action_input: "Your balance is 912.40." }],
    ["an action with no action_input", { action: "refund", reason: "Damaged on arrival" }],
    ["an action_input with no action", { action_input: "Typed into the form" }],
  ])("hides %s, as any other JSON", (_shape, value) => {
    expect(hide(value)).toBe(P);
    expect(hide(JSON.stringify(value))).toBe(P);
    const fenced = `Action:\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
    expect(hide(fenced)).toBe(`Action:\n\`\`\`json\n${P}`);
  });
});

describe("given a JSON text that repeats a key", () => {
  /** @scenario "A JSON text that repeats a key shows only the value that was checked" */
  it.each([
    [
      "beside the messages",
      `{"messages":[{"role":"user","content":"hi"}],"result":"${SECRET}","result":null}`,
      '{"messages":[{"role":"user","content":"hi"}],"result":null}',
    ],
    [
      "inside a message",
      `{"role":"user", "content":"${SECRET}", "content":"hi"}`,
      '{"role":"user","content":"hi"}',
    ],
  ])("leaves out the value no check read, %s", (_where, text, expected) => {
    expect(hide(text)).toBe(expected);
    expect(hide({ type: "text", value: text })).toEqual({ type: "text", value: expected });
  });

  /** @scenario "A JSON text that repeats a key shows only the value that was checked" */
  it("keeps a text whose every value is shown as it was spaced", () => {
    const message = { role: "user", content: 'Say "a  b" \\ then\n stop. 🙂' };

    expect(hide(JSON.stringify(message, null, 2))).toBe(JSON.stringify(message, null, 2));
    expect(hide(` ${JSON.stringify([message])}\n`)).toBe(` ${JSON.stringify([message])}\n`);
  });

  /** @scenario "A JSON text that repeats a key shows only the value that was checked" */
  it("rewrites a text that spells its characters another way", () => {
    expect(hide(String.raw`{"role":"user","content":"caf\u00e9"}`)).toBe(
      '{"role":"user","content":"café"}',
    );
  });
});

/** Keys that name the tool or the call a message came from. */
const TOOL_POINTERS = ["tool_name", "toolName", "tool", "function_name", "call_id"];
const HIDDEN_TEXT = { type: "text", value: P };

describe("given a record that names the tool it came from", () => {
  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it.each(TOOL_POINTERS)("hides what it says beside %s", (key) => {
    expect(hide([{ role: "assistant", [key]: "lookup", content: SECRET }])).toEqual([
      { role: "assistant", [key]: "lookup", content: P },
    ]);
    const part = { type: "text", [key]: "lookup", text: SECRET };
    expect(hide({ role: "user", content: [part] })).toEqual({
      role: "user",
      content: [{ ...part, text: P }],
    });
  });

  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it.each<[shape: string, value: unknown, expected: unknown]>([
    ["a typed value", { type: "text", tool_name: "x", value: SECRET }, { type: "text", value: P }],
    ["a request", { tool_name: "x", messages: [{ role: "assistant", content: SECRET }] }, P],
    ["a record of no known shape", { toolName: "x", id: "call_1", result: SECRET }, P],
    ["a request by its tool", { tool: "x", messages: [{ role: "user", content: SECRET }] }, P],
    ["a typed value by its call", { type: "text", call_id: "x", value: SECRET }, HIDDEN_TEXT],
  ])("hides %s that names a tool whole", (_shape, value, expected) => {
    expect(hide(value)).toEqual(expected);
    expect(hide(JSON.stringify(value))).toBe(
      typeof expected === "string" ? expected : JSON.stringify(expected),
    );
  });

  /** @scenario "A recognised tool turn keeps only its type, name and id" */
  it("keeps a message that names no tool, and hides an id beside a tool's name", () => {
    const message = { role: "assistant", tool_name: null, content: "It is fine." };

    expect(hide(message)).toEqual(message);
    expect(hide({ tool_name: "lookup", id: SECRET })).toBe(P);
  });
});

describe("given a record that carries a call's id or a tool's name", () => {
  const customer = { id: "cust_9", name: "Ana", balance: 42 };

  /** @scenario "A tool turn counts only where a tool turn belongs" */
  it.each(["tool_call_id", "tool_use_id", "toolCallId", "toolUseId", "tool_name", "toolName"])(
    "hides it whole outside a conversation when it holds %s",
    (key) => {
      const record = { [key]: "call_1", ...customer };

      expect(hide(record)).toBe(P);
      expect(hide([record])).toBe(P);
      expect(hide({ messages: [record] })).toBe(P);
      expect(hide(JSON.stringify(record))).toBe(P);
    },
  );

  /** @scenario "A tool turn counts only where a tool turn belongs" */
  it("keeps only the call's id where it stands in a message", () => {
    const answer = { tool_use_id: "call_1", content: SECRET, ...customer, type: "customer" };
    const shown = { tool_use_id: "call_1", content: P, id: P, name: P, balance: P, type: P };

    expect(hide({ role: "user", content: [answer] })).toEqual({ role: "user", content: [shown] });
    expect(hide({ role: "user", tool_use_id: "call_1", content: SECRET, name: "Ana" })).toEqual({
      role: "user",
      tool_use_id: "call_1",
      content: P,
      name: P,
    });
  });
});

type ResultCase = [shape: string, link: Record<string, unknown>];

describe("given a tool's result that holds an id and a name of its own", () => {
  const own = { id: "cust_9", index: 7, name: "Ana", function: { name: "Ana" } };
  const hidden = { id: P, index: P, name: P, function: P };

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it.each<ResultCase>([
    ["Anthropic's tool_result", { type: "tool_result", tool_use_id: "call_1" }],
    ["Vercel AI's tool-result", { type: "tool-result", toolCallId: "call_1", toolName: "lookup" }],
    ["OpenAI's function_call_output", { type: "function_call_output", call_id: "call_1" }],
    ["AutoGen's result", { type: "ToolCallExecutionEvent" }],
    ["an observation", { role: "observation" }],
  ])("hides both in %s and keeps which call it answers", (_shape, link) => {
    expect(hide({ ...link, ...own })).toEqual({ ...link, ...hidden });
  });

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it.each(["tool", "function"])("keeps the name of the tool a %s message is from", (role) => {
    const message = { role, tool_call_id: "call_1", name: "lookup", id: "cust_9", content: SECRET };

    expect(hide(message)).toEqual({ ...message, id: P, content: P });
  });

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it("keeps OpenTelemetry's id, which is the call's", () => {
    const part = { type: "tool_call_response", id: "call_1", name: "Ana", response: SECRET };

    expect(hide(part)).toEqual({ ...part, name: P, response: P });
  });

  /** @scenario "A tool result's own name and id are hidden with the rest of it" */
  it("hides a type or a role that is no known one", () => {
    expect(hide({ role: "tool", type: "Ana" })).toEqual({ role: "tool", type: P });
    expect(hide({ role: "Ana", type: "tool_result" })).toEqual({ role: P, type: "tool_result" });
  });
});

describe("given a message with a type", () => {
  /** @scenario "A message of an unknown type is hidden" */
  it.each([null, "message", "text", "human", "ai", "user", "assistant", "system"])(
    "shows one of type %s",
    (type) => {
      const message = { role: "user", type, content: "Hi there." };

      expect(hide({ messages: [message] })).toEqual({ messages: [message] });
    },
  );

  /** @scenario "A message of an unknown type is hidden" */
  it.each(["ToolMessage", "observation", "ToolReturn", "customer", "", 7])(
    "hides one of type %s",
    (type) => {
      const message = { role: "user", type, content: SECRET };

      expect(hide(message)).toBe(P);
      expect(hide({ messages: [message] })).toBe(P);
      expect(hide(JSON.stringify([message]))).toBe(P);
    },
  );

  /** @scenario "A message of an unknown type is hidden" */
  it("hides messages wrapped in a record of an unknown type", () => {
    const messages = [{ role: "user", content: SECRET }];

    expect(hide({ type: "ToolReturn", messages })).toBe(P);
    expect(hide([{ type: "ToolReturn", message: messages[0] }])).toBe(P);
  });
});

/** One message a tool was given or returned: as safe by its shape as any the user typed. */
const FORGED = { role: "user", content: SECRET };

describe("given tool data shaped like a chat message", () => {
  /** @scenario "Tool data shaped like a chat message is hidden" */
  it.each<[place: string, value: unknown]>([
    ["a tool's input", { tool_input: FORGED }],
    ["a tool's result", { tool_result: FORGED }],
    ["a list of results", { tool_results: [FORGED] }],
    ["an agent's steps", { intermediate_steps: [[{ tool: "lookup" }, FORGED]] }],
    ["bare arguments", { name: "lookup", arguments: FORGED }],
    ["a bare input and output", { input: FORGED, output: [FORGED] }],
    ["a result holding a conversation", { tool_result: { messages: [FORGED] } }],
    ["an argument printed as JSON", { tool_input: JSON.stringify(FORGED) }],
    ["a field no format uses", { payload: { data: [FORGED] } }],
    ["a tool turn's content", { role: "tool", content: [FORGED] }],
    ["a call's arguments", { tool_calls: [{ id: "c1", name: "lookup", args: FORGED }] }],
    ["another field of a message", { role: "user", content: "hi", metadata: FORGED }],
    ["a part of a message", { role: "user", content: [FORGED] }],
    ["JSON inside a message", { role: "user", content: JSON.stringify([FORGED]) }],
    ["a type that sounds like a tool's", { ...FORGED, type: "lookup_tool" }],
  ])("hides it in %s, as an object and as JSON", (_place, value) => {
    expect(JSON.stringify(hide(value))).not.toContain(SECRET);
    expect(hide(JSON.stringify(value))).not.toContain(SECRET);
    expect(JSON.stringify(hide({ type: "json", value }))).not.toContain(SECRET);
  });

  /** @scenario "Tool data shaped like a chat message is hidden" */
  it.each<[shape: string, value: unknown]>([
    ["a message", FORGED],
    ["a conversation", [FORGED]],
    ["a request", { messages: [FORGED] }],
    ["a typed text", { type: "text", value: SECRET }],
  ])("hides %s whole where nothing says what the value is", (_shape, value) => {
    expect(hideToolTurns({ value, placeholder: P })).toBe(P);
    expect(hideToolTurns({ value: JSON.stringify(value), placeholder: P })).toBe(P);
  });
});

describe("given a message on a path a supported format keeps messages on", () => {
  const question = { role: "user", content: "What is my balance?" };
  const answer = { role: "assistant", content: [{ type: "text", text: "It is fine." }] };
  const gemini = { role: "model", parts: [{ text: "It is fine." }] };

  /** @scenario "Messages of a supported format stay visible" */
  it.each<[path: string, value: unknown]>([
    ["the value itself", question],
    ["a list of messages", [question, answer]],
    ["messages", { messages: [question, answer] }],
    ["choices[].message", { choices: [{ message: answer }] }],
    ["a list of wrapped messages", [{ message: question }]],
    ["contents", { contents: [{ role: "user", parts: [{ text: "Hi." }] }] }],
    ["candidates[].content", { candidates: [{ content: gemini }] }],
  ])("shows it at %s, typed or not, as an object and as JSON", (_path, value) => {
    expect(hide(value)).toEqual(value);
    expect(hide(JSON.stringify(value))).toBe(JSON.stringify(value));
    expect(hide({ type: "json", value })).toEqual({ type: "json", value });
    const text = { type: "text", value: JSON.stringify(value) };
    expect(hide(text)).toEqual(text);
  });
});

describe("given a developer message, which is OpenAI's newer system message", () => {
  const question = { role: "user", content: "What is my balance?" };
  const developer = { role: "developer", content: "Answer in one sentence." };

  /** @scenario "A developer message stays visible like a system message" */
  it("shows its text and its role", () => {
    for (const value of [developer, [developer, question], { messages: [developer, question] }]) {
      expect(hide(value)).toEqual(value);
      expect(hide(JSON.stringify(value))).toBe(JSON.stringify(value));
    }
  });

  /** @scenario "A developer message stays visible like a system message" */
  it("still hides a tool call printed in it", () => {
    const content = `Answer in one sentence.\nAction: lookup\nAction Input: ${SECRET}`;

    expect(hide([{ ...developer, content }, question])).toEqual([
      { ...developer, content: `Answer in one sentence.\nAction: lookup\nAction Input: ${P}` },
      question,
    ]);
  });
});

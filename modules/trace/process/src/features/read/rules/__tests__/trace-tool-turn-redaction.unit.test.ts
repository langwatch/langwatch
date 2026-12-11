/**
 * The one shared tool-turn hider every trace read uses, across providers' shapes.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it } from "vitest";

import { hideToolTurns } from "../trace-tool-turn-redaction.rules.ts";

const P = "[REDACTED] (visible to Admins)";
const SECRET = "SECRET-4471";
const hide = (value: unknown): unknown => hideToolTurns(value, P);

describe("given tool turns in shapes beyond the common chat formats", () => {
  /** @scenario "A tool turn of an unrecognised shape is hidden except its name and id" */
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

  /** @scenario "A tool turn of an unrecognised shape is hidden except its name and id" */
  it("keeps the tool's name and call id", () => {
    expect(hide([{ toolUse: { toolUseId: "t1", name: "get", input: { city: SECRET } } }])).toEqual([
      { toolUse: { toolUseId: "t1", name: "get", input: P } },
    ]);
  });
});

describe("given content that only looks like a tool turn", () => {
  /** @scenario "A tool result quoted in a later model call is hidden" */
  it("leaves a toolbar part, prose about tool calls and a plain word untouched", () => {
    const value = [
      { type: "toolbar", text: "keep" },
      { role: "user", content: "What does the tool_calls field mean?" },
      "Paris",
    ];

    expect(hide(value)).toEqual(value);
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
  /** @scenario "A tool turn of an unrecognised shape is hidden except its name and id" */
  it("hides the depths instead of overflowing the stack", () => {
    const deep = `${'{"a":'.repeat(4000)}1${"}".repeat(4000)}`;

    expect(() => hide(deep)).not.toThrow();
    expect(hide(deep)).toContain(P);
  });
});

describe("given a flattened tool argument named like an identity key", () => {
  /** @scenario "A tool turn of an unrecognised shape is hidden except its name and id" */
  it("hides the argument and keeps the call's own name", () => {
    const hidden = hide({
      "llm.output_messages.0.message.tool_calls.0.function.name": "lookup",
      "llm.output_messages.0.message.tool_calls.0.function.arguments.name": SECRET,
      "llm.output_messages.0.message.tool_calls.0.function.arguments.id": SECRET,
      "llm.input_messages.1.role": "tool",
      "llm.input_messages.1.content.type": SECRET,
    }) as Record<string, unknown>;

    expect(JSON.stringify(hidden)).not.toContain(SECRET);
    expect(hidden["llm.output_messages.0.message.tool_calls.0.function.name"]).toBe("lookup");
  });
});

describe("given tool definitions in a request", () => {
  /** @scenario "Tool definitions keep only each definition's name" */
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

  /** @scenario "Tool definitions keep only each definition's name" */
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

  /** @scenario "Tool definitions keep only each definition's name" */
  it.each([
    ["flat, as the drawer and span detail read attributes", "gen_ai.tool.definitions"],
    ["unflattened, as the REST read carries span params", "gen_ai"],
  ])("keeps only each name in OpenTelemetry's tool definitions, %s", (_shape, key) => {
    const definitions = JSON.stringify([
      { name: "lookup", description: SECRET, parameters: { type: "object" } },
    ]);
    const value = key === "gen_ai" ? { gen_ai: { tool: { definitions } } } : { [key]: definitions };
    const hidden = JSON.stringify(hide(value));

    expect(hidden).not.toContain(SECRET);
    expect(hidden).toContain("lookup");
  });
});

describe("given tool content under flat keys on a span of any type", () => {
  /** @scenario "Tool input and result keys are hidden on a span of any type" */
  it.each([
    ["CrewAI's tool_input", [{ tool_input: { name: SECRET } }]],
    ["a flat tool_output key", { tool_output: SECRET }],
    ["a flattened tool_input attribute", { "crewai.task.tool_input": SECRET }],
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

describe("given a crafted role value with no closing quote", () => {
  /** @scenario "A tool turn printed inside text is hidden from the line where it opens" */
  it("answers in linear time", () => {
    const text = `x "role": "${"tool".repeat(32 * 1024)}`;
    const started = performance.now();
    hide(text);

    expect(performance.now() - started).toBeLessThan(200);
  });
});

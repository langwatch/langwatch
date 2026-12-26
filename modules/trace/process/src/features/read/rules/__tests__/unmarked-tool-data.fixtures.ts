/**
 * Tool data written by hand to get past the rules that show ordinary questions and answers.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */

export const SECRET = "SECRET-4471";

type Shape = [shape: string, value: unknown];

const json = (value: unknown): string => JSON.stringify(value);
const answered = (content: unknown) => [{ role: "assistant", content }];
const asked = (content: unknown) => [{ role: "user", content }];

/** A LangChain object as its own serialiser writes it. */
export const langChain = (name: string, kwargs: Record<string, unknown>) => ({
  lc: 1,
  type: "constructor",
  id: ["langchain", "schema", "messages", name],
  kwargs,
});

/** A value in the wrapper intake leaves OTLP's records in, inside a list. */
export function otlp(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(otlp) } };
  const values = Object.entries(value ?? {}).map(([key, item]) => ({ key, value: otlp(item) }));

  return { kvlistValue: { values } };
}

const numbered = (part: unknown) => [{ role: "user", contents: { 0: { message_content: part } } }];
const nested = ({ value, levels }: { value: unknown; levels: number }): unknown =>
  Array.from({ length: levels }).reduce((inner) => ({ a: inner }), value);

/** Each has a tool's mark, a name on no list or no speaker: hidden on every type of step. */
export const HIDDEN_SHAPES: Shape[] = [
  ["an answer beside a tool's name", { answer: SECRET, toolName: "x" }],
  ["a tool named a level down", { output: { answer: SECRET, meta: { tool_name: "x" } } }],
  [
    "a tool named in JSON text beside it",
    { answer: SECRET, meta: json({ tool_name: "x", tool_output: "y" }) },
  ],
  ["an output beside an input", { input: { acct: "1" }, output: SECRET }],
  ["a call with an answer", { name: "lookup", arguments: { a: 1 }, answer: SECRET }],
  [
    "a call encoded twice",
    { output: json(json({ tool_calls: [{ name: "x", args: { q: SECRET } }] })) },
  ],
  ["a call as an answer", answered(json({ name: "lookup", arguments: { acct: SECRET } }))],
  ["a call with parameters", answered(json({ name: "lookup", parameters: { acct: SECRET } }))],
  ["a call by its function", answered(json({ function: "lookup", args: { acct: SECRET } }))],
  ["ReAct steps in JSON", answered(json({ text: `Action: x\nAction Input: ${SECRET}` }))],
  [
    "an XML call in JSON",
    answered(json({ text: `<tool_call>{"name":"x","arguments":{"q":"${SECRET}"}}</tool_call>` })),
  ],
  ["a conversation in JSON", answered(json({ log: asked(SECRET) }))],
  ["a conversation in JSON in JSON", answered(json({ log: json(asked(SECRET)) }))],
  ["an unknown name in a user's JSON", asked(json({ balance: SECRET }))],
  ["a result in a user's JSON", asked(json({ result: SECRET }))],
  [
    "LangChain's ToolMessage",
    { messages: [langChain("ToolMessage", { content: SECRET, tool_call_id: "c" })] },
  ],
  [
    "a ToolMessage with no call id",
    { output: { messages: [langChain("ToolMessage", { content: SECRET })] } },
  ],
  [
    "a ToolMessage that claims a human",
    { messages: [langChain("ToolMessage", { type: "human", content: SECRET })] },
  ],
  [
    "a human message typed as a tool's",
    { messages: [langChain("HumanMessage", { type: "tool", content: SECRET })] },
  ],
  [
    "a class that names no speaker",
    { messages: [langChain("ChatMessage", { role: "user", content: SECRET })] },
  ],
  [
    "messages in a tool's class",
    { output: langChain("ToolNode", { messages: [langChain("AIMessage", { content: SECRET })] }) },
  ],
  [
    "a message of type tool",
    { output: { messages: [{ type: "tool", content: SECRET, additional_kwargs: {} }] } },
  ],
  [
    "a tool's message under data",
    { messages: [{ type: "tool", data: { content: SECRET, type: "tool" } }] },
  ],
  [
    "a tool's message under a human's",
    { messages: [{ type: "human", data: { content: SECRET, type: "tool" } }] },
  ],
  [
    "a call in additional_kwargs",
    {
      messages: [
        {
          type: "ai",
          content: "ok",
          additional_kwargs: { tool_calls: [{ function: { name: "x", arguments: SECRET } }] },
        },
      ],
    },
  ],
  [
    "a Command with a tool's message",
    {
      output: [{ update: { messages: [{ type: "tool", content: SECRET, name: "x" }] }, goto: [] }],
    },
  ],
  ["a Command's other field", { update: { balance: SECRET, messages: [] } }],
  ["a numbered tool result", numbered({ type: "tool_result", tool_use_id: "t", content: SECRET })],
  ["a numbered unknown part", numbered({ type: "json", json: SECRET })],
  [
    "a field beside a numbered part",
    [{ role: "user", contents: { 0: { other: SECRET, message_content: { text: "hi" } } } }],
  ],
  ["a typed value in a list", [{ type: "json", value: { tool_output: SECRET } }]],
  [
    "an OTLP tool message",
    [otlp({ role: "tool", parts: [{ type: "tool_call_response", response: SECRET }] })],
  ],
  ["OTLP inside JSON", { output: json(otlp({ tool_output: SECRET })) }],
  [
    "OTLP that repeats a key",
    [
      {
        kvlistValue: {
          values: [
            { key: "role", value: { stringValue: "tool" } },
            { key: "content", value: { stringValue: SECRET } },
            { key: "role", value: { stringValue: "user" } },
          ],
        },
      },
    ],
  ],
  ["a key and a value as an answer", answered(json([{ key: "tool_output", value: SECRET }]))],
  ["an OTLP tool message as an answer", answered(json([otlp({ role: "tool", content: SECRET })]))],
  [
    "a request's tool definitions",
    { model: "m", input: "hi", tools: [{ type: "function", name: "x", description: SECRET }] },
  ],
  ["a choice of tool in an answer", answered(json({ tool_choice: SECRET }))],
  [
    "a call's output in a request",
    { model: "m", input: [{ type: "function_call_output", call_id: "c", output: SECRET }] },
  ],
  [
    "a provider's result as content",
    asked({ toolResult: { toolUseId: "t", content: [{ text: SECRET }] } }),
  ],
  ["a status and a result as content", asked({ status: "ok", result: SECRET })],
  ["an unknown part of a message", answered([{ answer: SECRET }])],
  ["a message as content", answered({ role: "user", content: SECRET })],
  [
    "a printed ToolCallResult",
    `ToolCallResult(tool_name='x', tool_output=ToolOutput(blocks=[TextBlock(text='${SECRET}')]))`,
  ],
  [
    "a printed ToolCallResult in an answer",
    { answer: `ToolCallResult(tool_name='x', tool_output='${SECRET}')` },
  ],
  ["a call that holds messages", { name: "lookup", input: asked(SECRET) }],
  ["a run that holds messages", { input: { acct: "1" }, output: asked(SECRET) }],
  [
    "a mark below the reading limit",
    { answer: SECRET, state: nested({ value: { tool_name: "x" }, levels: 70 }) },
  ],
  [
    "more values than are read",
    { answer: SECRET, rows: Array.from({ length: 30_000 }, () => ["a"]) },
  ],
];

/** A name on no list, which hides an ordinary answer as well as a tool's data. */
export const UNLISTED_NAMES: Shape[] = [
  ["balance", { balance: SECRET }],
  ["result", { result: SECRET }],
  ["a customer's own record", { customer: { id: SECRET, name: SECRET } }],
];

/** Nothing tells these from what a person asked or a model answered: shown on a model's step. */
export const SHOWN_ON_MODEL_STEP: Shape[] = [
  ["a query", { query: SECRET }],
  ["an output", { output: SECRET }],
  ["a response", { response: SECRET }],
  ["an assistant's JSON", answered(json({ balance: SECRET }))],
  ["an output as content", answered({ output: SECRET })],
];

/** And this on a step of any type that does not say it is a tool's, as plain text is. */
export const MESSAGE_UNDER_OUTPUT = { output: asked(SECRET) };

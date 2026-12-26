/**
 * Attributes of steps whose settings, schemas or prompt variables have tool words in them.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
type StepAttributes = [what: string, attributes: Record<string, unknown>];

const schemaWith = (property: string) => ({
  type: "object",
  properties: { [property]: { type: "string" } },
});
const answerFormat = (property: string) => ({
  response_format: { type: "json_schema", json_schema: { schema: schemaWith(property) } },
});
const OFFERED = { weatherTool: { id: "weather", type: "function", function: { name: "weather" } } };
const VARIABLES = { tool_name: "drill", topic: "refunds" };

/** Steps that ran no tool: the tool words are in what the model was asked, offered or told. */
export const ORDINARY_SETTINGS: StepAttributes[] = [
  ...["tool_name", "tool", "function", "function_name"].map((property): StepAttributes => [
    `an answer format with a ${property}`,
    { "langwatch.params": answerFormat(property) },
  ]),
  ["a schema with a tool_name", { "ai.schema": schemaWith("tool_name") }],
  ["a schema as JSON text", { "ai.schema": JSON.stringify(schemaWith("tool_name")) }],
  ["a schema in short form", { "ai.schema": { tool: "string", tool_name: "string" } }],
  [
    "a requested output schema",
    { "gen_ai.request.structured_output_schema": schemaWith("tool_name") },
  ],
  [
    "a requested output schema as JSON text",
    { "gen_ai.request.structured_output_schema": JSON.stringify(schemaWith("tool_name")) },
  ],
  ["a requested output", { "gen_ai.request.structured_output": schemaWith("tool_name") }],
  ["prompt variables", { "langwatch.prompt.variables": { type: "json", value: VARIABLES } }],
  ["a flat prompt variable", { "langwatch.prompt.variables.tool_name": "drill" }],
  ["a prompt template's variables", { "llm.prompt_template.variables": VARIABLES }],
  ["a map of offered tools", { "langwatch.params": { tools: OFFERED } }],
  ["a requested map of offered tools", { "gen_ai.request.tools": OFFERED }],
  ["a map of tool definitions", { "gen_ai.tool.definitions": OFFERED }],
  ["the function to call", { "langwatch.params": { function_call: { name: "lookup" } } }],
];

/** Steps that ran a tool: the mark is the step's own, beside or among such settings. */
export const MARKED_SETTINGS: StepAttributes[] = [
  ...ORDINARY_SETTINGS.map(([what, attributes]): StepAttributes => [
    `a tool's name beside ${what}`,
    { ...attributes, "acme.tool.name": "lookup" },
  ]),
  [
    "a tool among the settings",
    { "langwatch.params": { ...answerFormat("tool_name"), tool: { name: "lookup" } } },
  ],
  ["a tool in otherwise empty settings", { "langwatch.params": { tool: { name: "lookup" } } }],
  ["a tool named in a request", { "acme.request.params.tool_name": "lookup" }],
  ["a tool under MCP's own method", { "mcp.tools.call.tool.name": "lookup" }],
  ["a tool's own schema", { "acme.tool.schema": { type: "tool" } }],
];

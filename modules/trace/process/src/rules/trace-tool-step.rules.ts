import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";

import { isPlainObject } from "./trace-attribute-redaction.rules.ts";

/** Between two words of a key: a dot, a space where any other separator was, or nothing. */
const GAP = String.raw`(?: \. | )?`;
const ONE_CALL = `${GAP}(?:call|use|invocation|execution)`;
/**
 * A tool, or the call of one: `mcp_tool`, `function_tool`, `tool_call.function`, `function_call`.
 * A `function` alone is any function a step may be about, such as a cloud function's own name:
 * only what went into it or came out marks a call, see `FUNCTION_DATA`.
 */
const ONE_TOOL = [
  `(?:(?:(?:mcp|function) ?)?tool(?:${ONE_CALL})?|function${ONE_CALL})`,
  `(?:${GAP}function)?`,
].join("");
const DETAILS = [
  "name|id|type|kind|title|description|parameters?|params|arguments?|args|kwargs",
  "input|output|result|response|content|schema|json",
].join("|");
const DETAIL_END = String.raw`(?: (?:json|schema|\d+))*`;
const ONE_DETAIL = `${GAP}(?:${DETAILS})${DETAIL_END}`;
/** The data of a function's call: `function.arguments`, `function_args`, `function_result`. */
const FUNCTION_DATA = `function${GAP}(?:arguments?|args|kwargs|input|output|result|response)${DETAIL_END}`;

/** A key that is the tool or its call itself: `tool`, `gen_ai.tool.call`, `mcp_tool`. */
const TOOL_KEY = new RegExp(String.raw`(?<=^| \. )${ONE_TOOL}$`);

/**
 * A key for one detail of the tool or its call: `tool.name`, `toolCallId`, `tool_args_0`. Nothing
 * else may follow in its segment, so `tool_input_tokens` and `tool_call_count` are none.
 */
const TOOL_DETAIL_KEY = new RegExp(
  String.raw`(?:^| )(?:${ONE_TOOL}${ONE_DETAIL}|${FUNCTION_DATA})(?= \. |$)`,
);

/**
 * What comes before a tool that did not run here: one that was chosen, one in a list, offered or in
 * a message, and a name inside a schema or definition, which says what a value may look like.
 */
const LISTS = "tools|functions|calls|messages|choices|prompts?|completions?|candidates";
const DESCRIBES = "schema|definitions|response format";
const NOT_RUN_HERE = new RegExp(
  String.raw`(?:^| )(?:choice|(?:${LISTS}) \. \d+|(?:${DESCRIBES}) \.)(?: |$)`,
);

/**
 * Keys spelt like a tool step's own: OpenInference's for the call a model asked for, and
 * OpenTelemetry's for the line of code a step came from.
 */
const ORDINARY_KEY = /^(?:llm \. function call|code \. function)(?: |$)/;

/** A key saying what a step did. An error's type can name a tool the model only asked for. */
const KIND_KEY = /(?:^| )(?:type|kind|operation|method|(?:operation|method)(?: \.)? (?:name|id))$/;
const ERROR_TYPE_KEY = /(?:^| )(?:error|exception)(?: \.)? type$/;

/** A kind that is a tool's or its result's. A bare `function` is any traced function's kind. */
const TOOL_KIND = new RegExp(
  [
    "(?:^| )(?:(?:mcp ?)?tool(?: ?(?:calls?|use|invocation|execution))?|tools ?call|mcp ?call",
    "|function ?calls?|(?:execute|call|invoke|run) function)(?: ?(?:result|response|output))?$",
    "|^tools$",
  ].join(""),
);

/** What a `tool` or `function_call` setting holds where it names no tool. */
const NAMES_NO_TOOL: ReadonlySet<string> = new Set([
  "",
  "any",
  "auto",
  "false",
  "none",
  "required",
  "true",
]);

/** Beyond this nesting a record counts as a tool's: fail-closed, and no stack overflow. */
const MAX_DEPTH = 64;

/**
 * Keys holding the conversation, whose own words and calls say nothing about the step. The bare
 * `input` and `output` also hold other attributes (`input.value`), so they are read through.
 */
const CONVERSATION_KEYS: readonly string[] = [
  ...CONTENT_KEY_CATALOG.input,
  ...CONTENT_KEY_CATALOG.output,
  ...CONTENT_KEY_CATALOG.system,
].filter((key) => key !== "input" && key !== "output");

const REQUEST_KEYS: readonly string[] = [
  "ai.settings",
  "gen_ai.request",
  "langwatch.params",
  "llm.invocation_parameters",
  "llm.request",
];

/**
 * What a request offered a model and the variables its prompt was filled with. Named, as they are
 * spelt like real marks: `tools.weatherTool.id` beside `mcp.tools.call.tool.name`. The rest of a
 * request is read: any step can record `langwatch.params`, so a tool named there counts.
 */
const REQUEST_CONTENT_KEYS: readonly string[] = [
  ...REQUEST_KEYS.flatMap((key) => [`${key}.tools`, `${key}.functions`, `${key}.function_call`]),
  "gen_ai.request.structured_output",
  "langwatch.prompt.variables",
  "llm.prompt_template.variables",
];

/** Where customers put values of their own, under names they choose. */
const CUSTOM_METADATA_KEYS: readonly string[] = [
  "metadata",
  "langwatch.metadata",
  "ai.telemetry.metadata",
  "ai.settings.context",
];

const UNREAD_KEYS: readonly string[] = [
  ...CONVERSATION_KEYS,
  ...REQUEST_CONTENT_KEYS,
  ...CUSTOM_METADATA_KEYS,
];

/** Whether a key holds a conversation, an offer or custom metadata: nothing about the step. */
const isUnread = (path: string): boolean =>
  UNREAD_KEYS.some((key) => path === key || path.startsWith(`${key}.`));

/** The words of a name in lower case, its dots apart: `ai.toolCall.id` is `ai . tool call . id`. */
export function wordsOf(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/[./:]+/g, " . ")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .trim()
    .toLowerCase();
}

/** Whether a kind is a tool's. Vercel AI writes the step's own name after it: `ai.toolCall x`. */
function isToolKind(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const [kind = ""] = value.trim().split(/\s/, 1);

  return TOOL_KIND.test(wordsOf(kind).replaceAll(" . ", " "));
}

/** What every key read here has in it; most have none, and a read asks this of every attribute. */
const MAY_BE_MARK = /tool|function|type|kind|operation|method/i;

/** Whether one attribute says that its step is a tool's, whoever wrote it. */
function isToolMark({ path, value }: { path: string; value: unknown }): boolean {
  if (!MAY_BE_MARK.test(path) || isUnread(path)) return false;
  const words = wordsOf(path);
  if (ORDINARY_KEY.test(words)) return false;
  const isKind = KIND_KEY.test(words) && !ERROR_TYPE_KEY.test(words) && isToolKind(value);
  if (isKind && !NOT_RUN_HERE.test(words)) return true;
  const isNamed = typeof value === "string" && !NAMES_NO_TOOL.has(value.trim().toLowerCase());
  const mark = TOOL_DETAIL_KEY.exec(words) ?? (isNamed ? TOOL_KEY.exec(words) : null);

  return mark !== null && !NOT_RUN_HERE.test(words.slice(0, mark.index));
}

function holdsToolMark({
  node,
  prefix,
  depth,
}: {
  node: Record<string, unknown>;
  prefix: string;
  depth: number;
}): boolean {
  if (depth > MAX_DEPTH) return true;

  return Object.entries(node).some(([key, value]) => {
    const path = `${prefix}${key}`;
    if (value == null) return false;
    if (!isPlainObject(value) || Object.keys(value).length === 0) {
      return isToolMark({ path, value });
    }

    return !isUnread(path) && holdsToolMark({ node: value, prefix: `${path}.`, depth: depth + 1 });
  });
}

/** Libraries that put a tool's result, as plain text, on a step that does not say so. */
const UNMARKED_RESULT_SCOPES: ReadonlySet<string> = new Set([
  "openinference.instrumentation.smolagents",
]);
/** The step types that say nothing of what the step did. */
const GENERIC_STEP_TYPES: ReadonlySet<string> = new Set(["span", "chain", "unknown"]);

/** Whether a step may hold a tool's result unsaid, by the library that sent it and its type. */
export function mayHoldUnmarkedResult({
  scopeName,
  type,
}: {
  scopeName: string;
  type: string;
}): boolean {
  return UNMARKED_RESULT_SCOPES.has(scopeName) && GENERIC_STEP_TYPES.has(type);
}

/** Attributes known to be a tool step's by what they were made from: see {@link keepToolMark}. */
const toolStepAttributes = new WeakSet<object>();

/**
 * Whether attributes, flat or nested, are a tool step's: by kind, or by naming the one tool it ran
 * or a detail of that call, under any prefix. Tools offered or chosen, counts, calls in messages,
 * and names in a schema, a prompt's variables or custom metadata are none.
 */
export function declaresToolStep(attributes: unknown): boolean {
  if (!isPlainObject(attributes)) return false;

  return (
    toolStepAttributes.has(attributes) || holdsToolMark({ node: attributes, prefix: "", depth: 0 })
  );
}

/**
 * The attributes `to` made from `from`, still known as a tool step's when making them lost the
 * mark: unflattening keeps one of `gen_ai` and `gen_ai.tool.name`, a preview cuts records short.
 * `isToolStep` marks them where something beside the attributes tells.
 */
export function keepToolMark<T>({
  from,
  to,
  isToolStep = false,
}: {
  from: unknown;
  to: T;
  isToolStep?: boolean;
}): T {
  if (isPlainObject(to) && (isToolStep || declaresToolStep(from))) toolStepAttributes.add(to);

  return to;
}

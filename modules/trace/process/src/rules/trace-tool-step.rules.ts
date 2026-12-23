import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";

import { isPlainObject } from "./trace-attribute-redaction.rules.ts";

/** Between two words of a key: a dot, a space where any other separator was, or nothing. */
const GAP = String.raw`(?: \. | )?`;
const ONE_TOOL = "(?:mcp ?)?(?:tool|function)";
const ONE_CALL = `${GAP}(?:call|use|invocation|execution)`;
const DETAILS = [
  "name|id|type|kind|title|description|parameters?|params|arguments?|args|kwargs",
  "input|output|result|response|content|schema|json",
].join("|");
const ONE_DETAIL = String.raw`${GAP}(?:${DETAILS})(?: (?:json|schema|\d+))*`;

/** A key that is the tool or its call itself: `tool`, `gen_ai.tool.call`, `mcp_tool`. */
const TOOL_KEY = new RegExp(String.raw`(?:^| \. )${ONE_TOOL}(?:${ONE_CALL})?$`);

/**
 * A key for one detail of the tool or its call: `tool.name`, `toolCallId`, `tool_args_0`. Nothing
 * else may follow in its segment, so `tool_input_tokens` and `tool_call_count` are none.
 */
const TOOL_DETAIL_KEY = new RegExp(
  String.raw`(?:^| )${ONE_TOOL}(?:${ONE_CALL})?${ONE_DETAIL}(?= \. |$)`,
);

/** What comes before a tool that was only chosen, or is one in a list: offered, or in a message. */
const LISTS = "tools|functions|calls|definitions|messages|choices|prompts?|completions?|candidates";
const NOT_RUN_HERE = new RegExp(String.raw`(?:^| )(?:choice|(?:${LISTS}) \. \d+)(?: |$)`);

/**
 * Keys spelt like a tool's on ordinary steps: OpenTelemetry's source location, OpenInference's
 * call a model asked for, and the name Vercel AI's telemetry gives any step.
 */
const ORDINARY_KEY =
  /^(?:code \. function|llm \. function call)(?: |$)|(?:^| )telemetry \. function id$/;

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

const isConversation = (path: string): boolean =>
  CONVERSATION_KEYS.some((key) => path === key || path.startsWith(`${key}.`));

/** The words of a name in lower case, its dots apart: `ai.toolCall.id` is `ai . tool call . id`. */
function wordsOf(name: string): string {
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
  if (!MAY_BE_MARK.test(path) || isConversation(path)) return false;
  const words = wordsOf(path);
  if (ORDINARY_KEY.test(words)) return false;
  const isKind = KIND_KEY.test(words) && !ERROR_TYPE_KEY.test(words) && isToolKind(value);
  if (isKind) return !NOT_RUN_HERE.test(words);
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

    return (
      !isConversation(path) && holdsToolMark({ node: value, prefix: `${path}.`, depth: depth + 1 })
    );
  });
}

/** Attributes known to be a tool step's by what they were made from: see {@link keepToolMark}. */
const toolStepAttributes = new WeakSet<object>();

/**
 * Whether a step's attributes, flat or nested, say that the step is a tool or a tool's result:
 * by its kind, or by naming the one tool it ran or a detail of that call, under any prefix. Tools
 * offered to a model, its choice of one, counts, and calls inside messages are none.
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
 */
export function keepToolMark<T>({ from, to }: { from: unknown; to: T }): T {
  if (isPlainObject(to) && declaresToolStep(from)) toolStepAttributes.add(to);

  return to;
}

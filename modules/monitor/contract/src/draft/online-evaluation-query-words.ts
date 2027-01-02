/**
 * The words the editor's What to evaluate section shows for one LangWatchQL statement, and the
 * printer that turns edits made in Simple or Variables back into that statement. Pure:
 * the parse itself comes from monitor.describeQuery. ADR-235.
 */
import {
  APPLICATION_TRAFFIC_WORDS,
  applicationTrafficConditionOf,
  isApplicationTrafficCondition,
} from "@langwatch/evaluator-contract";

import {
  MONITOR_DEFAULT_VARIABLES,
  printMonitorQuery,
  type MonitorConditionKind,
  type MonitorMatchPlan,
} from "../index.ts";
import { isPeriodCondition } from "./online-evaluation-batch.ts";

/** One top-level AND condition of the WHERE, as source text, with its vocabulary kind. */
export type QueryCondition = Readonly<{ text: string; kind: MonitorConditionKind }>;

/** One aliased selection: what the judge reads as `{{name}}`. */
export type QueryVariable = Readonly<{ name: string; expression: string }>;

/** The parts the sentence and the rows are drawn from. */
export type QueryParts = Readonly<{
  conditions: readonly QueryCondition[];
  variables: readonly QueryVariable[];
}>;

/** What one judged item is: a trace or a conversation. A batch judges one of them too. */
export type EditorLevel = "trace" | "conversation";

/** The level picker's choice: a trace, a conversation, or a batch of either. */
export type LevelChoice = EditorLevel | "batch";

/**
 * Which conditions a form offers: on a trace, on a conversation (the `conversations` view), or
 * on the trace that ends a conversation ("Also ends when", a condition over traces).
 */
export type ConditionScope = EditorLevel | "conversation_end";

/** The fields a condition can be written on from Simple or Variables. */
export const CONDITION_FIELDS = [
  { key: "metadata", label: "Metadata", ops: ["=", "!="], numeric: false, needsKey: true },
  {
    key: "conversation_metadata",
    label: "Metadata",
    ops: ["=", "!="],
    numeric: false,
    needsKey: true,
  },
  { key: "model", label: "Model", ops: ["="], numeric: false, needsKey: false },
  { key: "trace_name", label: "Trace name", ops: ["=", "!="], numeric: false, needsKey: false },
  { key: "cost", label: "Cost", ops: [">", ">=", "<", "<="], numeric: true, needsKey: false },
  {
    key: "duration",
    label: "Duration (ms)",
    ops: [">", ">=", "<", "<="],
    numeric: true,
    needsKey: false,
  },
  { key: "input", label: "Input", ops: ["mentions"], numeric: false, needsKey: false },
  { key: "output", label: "Output", ops: ["mentions"], numeric: false, needsKey: false },
  { key: "span", label: "Span name", ops: ["="], numeric: false, needsKey: false },
  { key: "tool", label: "Tool called", ops: ["="], numeric: false, needsKey: false },
  {
    key: "conversation_ended",
    label: "Conversation ended",
    ops: ["yes"],
    numeric: false,
    needsKey: false,
  },
  {
    key: "evaluation",
    label: "Another evaluation",
    ops: ["=", "passed", "failed"],
    numeric: false,
    needsKey: false,
  },
  { key: "turns", label: "Traces", ops: [">", ">=", "<", "<="], numeric: true, needsKey: false },
  { key: "user", label: "User ID", ops: ["=", "!="], numeric: false, needsKey: false },
  { key: "customer", label: "Customer ID", ops: ["=", "!="], numeric: false, needsKey: false },
  { key: "label", label: "Label", ops: ["="], numeric: false, needsKey: false },
  { key: "error", label: "Had an error", ops: ["yes"], numeric: false, needsKey: false },
  {
    key: "application_trace",
    label: "Live application",
    ops: ["yes"],
    numeric: false,
    needsKey: false,
  },
  {
    key: "application_conversation",
    label: "Live application",
    ops: ["yes"],
    numeric: false,
    needsKey: false,
  },
  { key: "custom", label: "Custom condition", ops: ["sql"], numeric: false, needsKey: false },
] as const;

/** The field written as SQL, offered only where the project runs the micro-batch (ADR-246). */
export const CUSTOM_FIELD_KEY = "custom" as const;

/** The field on another evaluation's result, offered only where the micro-batch runs (ADR-254). */
export const EVALUATION_FIELD_KEY = "evaluation" as const;

/** The field that takes no value: the trace either ended its conversation or did not. */
export const CONVERSATION_ENDED_FIELD_KEY = "conversation_ended" as const;

/** The field keeping the live application's traffic, by the item it filters. */
const APPLICATION_FIELD_KEYS = {
  trace: "application_trace",
  conversation: "application_conversation",
} as const satisfies Record<EditorLevel, string>;

/** Whether a field keeps only the live application's traffic; it takes no value. */
export function isApplicationField(key: string): boolean {
  return key === APPLICATION_FIELD_KEYS.trace || key === APPLICATION_FIELD_KEYS.conversation;
}

/** The field on a metadata key, by the item it filters: a conversation reads its last trace's. */
const METADATA_FIELD_KEYS = {
  trace: "metadata",
  conversation: "conversation_metadata",
} as const satisfies Record<EditorLevel, string>;

/** Whether a field compares a metadata key, at either level. */
function isMetadataField(key: string): boolean {
  return key === METADATA_FIELD_KEYS.trace || key === METADATA_FIELD_KEYS.conversation;
}

/** The fields offered where the micro-batch runs, and nowhere else (ADR-246, ADR-254). */
const MICROBATCH_FIELD_KEYS: readonly string[] = [CUSTOM_FIELD_KEY, EVALUATION_FIELD_KEY];

/** Whether a field is offered only where the micro-batch runs. */
export function isMicrobatchField(key: ConditionFieldKey): boolean {
  return MICROBATCH_FIELD_KEYS.includes(key);
}

/** The fields only the `conversations` view answers. */
const CONVERSATION_FIELD_KEYS: readonly string[] = [
  APPLICATION_FIELD_KEYS.conversation,
  METADATA_FIELD_KEYS.conversation,
  "turns",
  "user",
  "customer",
  "label",
  "error",
];

/** The trace fields an end condition leaves out: the attribute has its own control. */
const NOT_AN_END_FIELD_KEYS: readonly string[] = [
  APPLICATION_FIELD_KEYS.trace,
  CONVERSATION_ENDED_FIELD_KEY,
  EVALUATION_FIELD_KEY,
];

/** Whether a scope offers a field; model and custom read the same on both views. */
export function isFieldInScope({ key, scope }: { key: string; scope: ConditionScope }): boolean {
  if (key === "model" || key === CUSTOM_FIELD_KEY) return true;
  if (scope === "conversation") return CONVERSATION_FIELD_KEYS.includes(key);
  if (CONVERSATION_FIELD_KEYS.includes(key)) return false;
  return scope === "trace" || !NOT_AN_END_FIELD_KEYS.includes(key);
}

/** The fields the condition form offers, by scope and whether the project runs the micro-batch. */
export function offeredConditionFields({
  isMicrobatchOn,
  scope = "trace",
}: {
  isMicrobatchOn: boolean;
  scope?: ConditionScope;
}): ConditionField[] {
  return CONDITION_FIELDS.filter(
    (field) =>
      (isMicrobatchOn || !MICROBATCH_FIELD_KEYS.includes(field.key)) &&
      isFieldInScope({ key: field.key, scope }),
  );
}

type ConditionField = (typeof CONDITION_FIELDS)[number];
export type ConditionFieldKey = ConditionField["key"];

/**
 * A condition as the popover edits it: a field, an operator, a value and a key: the metadata key,
 * or for another evaluation, the id of the evaluation whose result it reads.
 */
export type ConditionWords = Readonly<{
  field: ConditionFieldKey;
  op: string;
  value: string;
  key?: string;
}>;

export function conditionField(key: ConditionFieldKey): ConditionField {
  return CONDITION_FIELDS.find((field) => field.key === key) ?? CONDITION_FIELDS[0];
}

/** The sources a variable can be picked from. */
export const VARIABLE_SOURCES = [
  {
    key: "input",
    label: "Input",
    detail: "the trace's input",
    expression: "CapturedInput",
  },
  {
    key: "output",
    label: "Output",
    detail: "the trace's output",
    expression: "CapturedOutput",
  },
  {
    key: "trace",
    label: "Trace",
    detail: "as readable text",
    expression: "llm_readable_trace(TraceId, 8000)",
  },
  {
    key: "tools",
    label: "Tools called",
    detail: "the tools the trace called",
    expression: "tool_names(TraceId)",
  },
] as const;

/** The sources a conversation-level variable can be picked from, over the `conversations` view. */
export const CONVERSATION_VARIABLE_SOURCES = [
  {
    key: "conversation",
    label: "Conversation",
    detail: "what was said, turn by turn",
    expression: "conversation(ConversationId)",
  },
  {
    key: "thread",
    label: "Conversation with tools",
    detail: "each turn with the agent's work",
    expression: "llm_readable_thread(ConversationId, 8000)",
  },
  {
    key: "first_message",
    label: "First message",
    detail: "the message that opened it",
    expression: "first_user_message(ConversationId)",
  },
  {
    key: "last_trace",
    label: "Last trace",
    detail: "the trace that ended it, as readable text",
    expression: "llm_readable_trace(TraceId, 8000)",
  },
] as const;

export type VariableSourceKey =
  | (typeof VARIABLE_SOURCES)[number]["key"]
  | (typeof CONVERSATION_VARIABLE_SOURCES)[number]["key"];

/** One source the variable menu offers. */
export type VariableSourceOption = Readonly<{
  key: VariableSourceKey;
  label: string;
  detail: string;
  expression: string;
}>;

/** The sources the variable menu offers at a level. */
export function variableSourcesFor(level: EditorLevel): readonly VariableSourceOption[] {
  return level === "conversation" ? CONVERSATION_VARIABLE_SOURCES : VARIABLE_SOURCES;
}

const STRING = String.raw`'((?:[^'\\]|\\.)*)'`;
const OPERATOR = String.raw`(=|!=|<>|>=|<=|>|<)`;
const NUMBER = String.raw`(-?\d+(?:\.\d+)?)`;

/** The text's string literals. One that never closes is read once, and is none. */
function stringLiteralsOf(text: string): string[] {
  const read = text.match(/'(?:[^'\\]|\\.)*'?/g) ?? [];
  return read.filter((literal) => /^'(?:[^'\\]|\\.)*'$/.test(literal));
}

/** Escapes the printer writes back the same way; any other one keeps a condition out of words. */
const PRINTED_ESCAPES = /^(?:[^\\]|\\[\\'])*$/;

/** Reads a ClickHouse string literal's body back to its value. */
export function unquote(body: string): string {
  return body.replace(/\\(.)/g, "$1");
}

/** A value as a ClickHouse string literal; backslashes and quotes escaped. */
export function quoteLiteral(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/**
 * The span output source: one field of a named span's output, read with `span_output`. It never
 * runs on the arriving trace, so the menu offers it only where the micro-batch runs (ADR-248).
 */
export const SPAN_OUTPUT_SOURCE = {
  key: "span_output",
  label: "Span output",
  detail: "a field of one span's output",
} as const;

/** A span output variable as the form edits it: the span's name and where in its output. */
export type SpanOutputWords = Readonly<{ spanName: string; path: string }>;

/** `span_output(TraceId, 'name', '$.path')`. */
export function printSpanOutput(words: SpanOutputWords): string {
  return `span_output(TraceId, ${quoteLiteral(words.spanName)}, ${quoteLiteral(words.path.trim())})`;
}

/** The span name and path of a `span_output` over TraceId; undefined for anything else. */
export function parseSpanOutput(expression: string): SpanOutputWords | undefined {
  const match = new RegExp(
    String.raw`^span_output\(\s*TraceId\s*,\s*${STRING}\s*,\s*${STRING}\s*\)$`,
  ).exec(expression.trim());
  if (!match) return undefined;
  return { spanName: unquote(match[1] ?? ""), path: unquote(match[2] ?? "") };
}

/** What stops a span output from being written; the server checks the path's grammar. */
export function describeSpanOutputProblem(words: SpanOutputWords): string | undefined {
  if (!words.spanName.trim()) return "Name the span.";
  if (!words.path.trim().startsWith("$")) return "Start the path with $, such as $.status.";
  return undefined;
}

/** The name a span output variable starts from: the path's last key, else the span's name. */
function spanOutputBaseName(words: SpanOutputWords): string {
  const lastKey = /(?:\.([A-Za-z_][\w-]*)|\['([^']+)'\])$/.exec(words.path.trim());
  const raw = lastKey?.[1] ?? lastKey?.[2] ?? words.spanName;
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/(?<!_)_+$/, "");
  return name === "" ? "span_output" : name;
}

const METADATA = new RegExp(
  String.raw`^Attributes\['metadata\.([^']+)'\]\s*${OPERATOR}\s*${STRING}$`,
);
const LAST_TRACE_HEAD = /^TraceId\s+IN\s*\(\s*SELECT\s+TraceId\s+FROM\s+traces\s+WHERE\s/i;

/** The condition put on a conversation's last trace, whose id is the row's own, on one line. */
function findLastTraceConditions(text: string): string[] {
  const head = LAST_TRACE_HEAD.exec(text)?.[0];
  if (head === undefined || !text.endsWith(")")) return [];
  const condition = text.slice(head.length, -1).trim();
  return condition === "" || /[\n\r\u2028\u2029]/.test(condition) ? [] : [condition];
}

const normaliseOp = (op: string) => (op === "<>" ? "!=" : op);

const TRACE_COLUMNS: Readonly<Record<string, ConditionFieldKey>> = {
  TraceName: "trace_name",
  TotalCost: "cost",
  TotalDurationMs: "duration",
};

const COLUMN_OF: Readonly<Record<string, string>> = {
  trace_name: "TraceName",
  cost: "TotalCost",
  duration: "TotalDurationMs",
  turns: "TraceCount",
  user: "UserId",
  customer: "CustomerId",
};

/** The text columns of the `conversations` view a condition compares. */
const CONVERSATION_TEXT_COLUMNS: Readonly<Record<string, ConditionFieldKey>> = {
  UserId: "user",
  CustomerId: "customer",
};

/** The condition as a field, operator and value; undefined when its form could not write it. */
export function parseConditionWords(condition: QueryCondition): ConditionWords | undefined {
  const literals = stringLiteralsOf(condition.text);
  const isReprintable = literals.every((literal) => PRINTED_ESCAPES.test(literal.slice(1, -1)));
  if (!isReprintable || /[\r\n]/.test(literals.join(""))) return undefined;
  const words = parseCondition(condition);
  if (!words) return undefined;
  const offered: readonly string[] = conditionField(words.field).ops;
  const isWritable = offered.includes(words.op) && describeConditionProblem(words) === undefined;
  return isWritable ? words : undefined;
}

/** The condition keeping the live application's traffic, as each item prints it. */
function parseApplicationCondition(text: string): ConditionWords | undefined {
  for (const item of ["trace", "conversation"] as const) {
    if (isApplicationTrafficCondition({ condition: text, item })) {
      return { field: APPLICATION_FIELD_KEYS[item], op: "yes", value: "" };
    }
  }
  return undefined;
}

function parseCondition(condition: QueryCondition): ConditionWords | undefined {
  const text = condition.text.trim();
  const application = parseApplicationCondition(text);
  if (application) return application;
  const [lastTrace] = findLastTraceConditions(text);
  const metadata = METADATA.exec(lastTrace ?? text);
  if (metadata) {
    const [, key = "", op = "=", value = ""] = metadata;
    if (!/^[\w.-]+$/.test(key)) return undefined;
    const field = METADATA_FIELD_KEYS[lastTrace === undefined ? "trace" : "conversation"];
    return { field, key, op: normaliseOp(op), value: unquote(value) };
  }
  const model = new RegExp(String.raw`^has\(\s*Models\s*,\s*${STRING}\s*\)$`).exec(text);
  if (model) return { field: "model", op: "=", value: unquote(model[1] ?? "") };
  const name = new RegExp(String.raw`^TraceName\s*${OPERATOR}\s*${STRING}$`).exec(text);
  if (name)
    return { field: "trace_name", op: normaliseOp(name[1] ?? "="), value: unquote(name[2] ?? "") };
  const numeric = new RegExp(
    String.raw`^(TotalCost|TotalDurationMs)\s*${OPERATOR}\s*${NUMBER}$`,
  ).exec(text);
  if (numeric) {
    const [, column = "", op = ">", value = ""] = numeric;
    const field = TRACE_COLUMNS[column];
    return field ? { field, op: normaliseOp(op), value } : undefined;
  }
  const mentions = new RegExp(
    String.raw`^positionCaseInsensitive\(\s*(CapturedInput|CapturedOutput)\s*,\s*${STRING}\s*\)\s*>\s*0$`,
  ).exec(text);
  if (mentions) {
    const field = mentions[1] === "CapturedInput" ? "input" : "output";
    return { field, op: "mentions", value: unquote(mentions[2] ?? "") };
  }
  return (
    parseConversationCondition(text) ?? parseSpanCondition(text) ?? parseEvaluationCondition(text)
  );
}

/** A condition on the `conversations` view: its traces, user, customer, labels or errors. */
function parseConversationCondition(text: string): ConditionWords | undefined {
  const turns = new RegExp(String.raw`^TraceCount\s*${OPERATOR}\s*(\d+)$`).exec(text);
  if (turns) return { field: "turns", op: normaliseOp(turns[1] ?? ">"), value: turns[2] ?? "" };
  const named = new RegExp(String.raw`^(UserId|CustomerId)\s*${OPERATOR}\s*${STRING}$`).exec(text);
  const namedField = named ? CONVERSATION_TEXT_COLUMNS[named[1] ?? ""] : undefined;
  if (named && namedField) {
    return { field: namedField, op: normaliseOp(named[2] ?? "="), value: unquote(named[3] ?? "") };
  }
  const label = new RegExp(String.raw`^has\(\s*Labels\s*,\s*${STRING}\s*\)$`).exec(text);
  if (label) return { field: "label", op: "=", value: unquote(label[1] ?? "") };
  if (/^HasError\s*=\s*1$/.test(text)) return { field: "error", op: "yes", value: "" };
  return undefined;
}

/** A condition on the trace's spans: a span name, a tool called or the conversation's end. */
function parseSpanCondition(text: string): ConditionWords | undefined {
  const span = new RegExp(
    String.raw`^TraceId\s+IN\s*\(\s*SELECT\s+TraceId\s+FROM\s+spans\s+WHERE\s+SpanName\s*=\s*${STRING}\s*\)$`,
    "i",
  ).exec(text);
  if (span) return { field: "span", op: "=", value: unquote(span[1] ?? "") };
  const tool = TOOL_CALLED.exec(text);
  if (tool && TOOL_LITERALS.test(text)) {
    return { field: "tool", op: "=", value: unquote(tool[1] ?? "") };
  }
  if (CONVERSATION_ENDED.test(text) && CONVERSATION_ENDED_LITERALS.test(text)) {
    return { field: CONVERSATION_ENDED_FIELD_KEY, op: "yes", value: "" };
  }
  return undefined;
}

const SPANS_HEAD = String.raw`^TraceId\s+IN\s*\(\s*SELECT\s+TraceId\s+FROM\s+spans\s+WHERE\s+`;
/** A span the canonicaliser typed as a tool: its type, then its name. */
const TOOL_CALLED = new RegExp(
  String.raw`${SPANS_HEAD}SpanAttributes\['langwatch\.span\.type'\]\s*=\s*'tool'\s+AND\s+SpanName\s*=\s*${STRING}\s*\)$`,
  "i",
);
const CONVERSATION_ENDED = new RegExp(
  String.raw`${SPANS_HEAD}SpanAttributes\['langwatch\.conversation\.ended'\]\s*=\s*'true'\s*\)$`,
  "i",
);
/** SQL keywords match in any case, but a string literal only as written: 'TRUE' is not 'true'. */
const TOOL_LITERALS = /\['langwatch\.span\.type'\]\s*=\s*'tool'\s/;
const CONVERSATION_ENDED_LITERALS = /\['langwatch\.conversation\.ended'\]\s*=\s*'true'\s*\)$/;

const EVALUATION_HEAD = String.raw`^TraceId\s+IN\s*\(\s*SELECT\s+TraceId\s+FROM\s+evaluations\s+WHERE\s+`;
const EVALUATOR_ID = String.raw`EvaluatorId\s*=\s*${STRING}`;
const EVALUATION_ANSWER = String.raw`(?:Label\s*=\s*${STRING}|Passed\s*=\s*([01]))`;
const ID_FIRST = new RegExp(
  String.raw`${EVALUATION_HEAD}${EVALUATOR_ID}\s+AND\s+${EVALUATION_ANSWER}\s*\)$`,
  "i",
);
const ANSWER_FIRST = new RegExp(
  String.raw`${EVALUATION_HEAD}${EVALUATION_ANSWER}\s+AND\s+${EVALUATOR_ID}\s*\)$`,
  "i",
);

/**
 * `TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'x' AND Label = 'y')`, with
 * the two predicates in either order, as the server reads the dependency.
 */
function parseEvaluationCondition(text: string): ConditionWords | undefined {
  const idFirst = ID_FIRST.exec(text);
  const answerFirst = idFirst ? undefined : ANSWER_FIRST.exec(text);
  if (!idFirst && !answerFirst) return undefined;
  const [id = "", label, passed] = idFirst
    ? idFirst.slice(1)
    : [answerFirst?.[3], answerFirst?.[1], answerFirst?.[2]];
  const key = unquote(id);
  if (label !== undefined) return { field: "evaluation", key, op: "=", value: unquote(label) };
  return { field: "evaluation", key, op: passed === "1" ? "passed" : "failed", value: "" };
}

/** The condition a new evaluation starts with: the live application's traffic only. */
function applicationTrafficOf(item: EditorLevel): QueryCondition {
  return {
    kind: item === "trace" ? "attribute" : "custom",
    text: applicationTrafficConditionOf(item),
  };
}

function metadataTextOf({ words, value }: { words: ConditionWords; value: string }): string {
  const key = quoteLiteral(`metadata.${(words.key ?? "").trim()}`);
  return `Attributes[${key}] ${words.op} ${quoteLiteral(value)}`;
}

/** The condition text the words print to; the inverse of `parseConditionWords`. */
export function printCondition(words: ConditionWords): QueryCondition {
  const value = conditionField(words.field).numeric ? words.value.trim() : words.value;
  switch (words.field) {
    case "application_trace":
      return applicationTrafficOf("trace");
    case "application_conversation":
      return applicationTrafficOf("conversation");
    case "metadata":
      return { kind: "attribute", text: metadataTextOf({ words, value }) };
    case "conversation_metadata":
      return {
        kind: "custom",
        text: `TraceId IN (SELECT TraceId FROM traces WHERE ${metadataTextOf({ words, value })})`,
      };
    case "model":
      return { kind: "model", text: `has(Models, ${quoteLiteral(value)})` };
    case "trace_name":
      return { kind: "trace_field", text: `TraceName ${words.op} ${quoteLiteral(value)}` };
    case "cost":
    case "duration":
      return { kind: "trace_field", text: `${COLUMN_OF[words.field]} ${words.op} ${value}` };
    case "turns":
      return { kind: "custom", text: `TraceCount ${words.op} ${value}` };
    case "user":
    case "customer":
      return {
        kind: "custom",
        text: `${COLUMN_OF[words.field]} ${words.op} ${quoteLiteral(value)}`,
      };
    case "label":
      return { kind: "custom", text: `has(Labels, ${quoteLiteral(value)})` };
    case "error":
      return { kind: "custom", text: "HasError = 1" };
    case "input":
    case "output": {
      const column = words.field === "input" ? "CapturedInput" : "CapturedOutput";
      return {
        kind: "text_contains",
        text: `positionCaseInsensitive(${column}, ${quoteLiteral(value)}) > 0`,
      };
    }
    case "span":
      return {
        kind: "span",
        text: `TraceId IN (SELECT TraceId FROM spans WHERE SpanName = ${quoteLiteral(value)})`,
      };
    case "tool":
      return {
        kind: "span",
        text: `TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = ${quoteLiteral(value)})`,
      };
    case "conversation_ended":
      return {
        kind: "span",
        text: "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')",
      };
    case "evaluation": {
      const answer =
        words.op === "="
          ? `Label = ${quoteLiteral(value)}`
          : `Passed = ${words.op === "passed" ? 1 : 0}`;
      return {
        kind: "evaluation",
        text: `TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = ${quoteLiteral(words.key ?? "")} AND ${answer})`,
      };
    }
    case "custom":
      return { kind: "custom", text: value.trim() };
  }
}

/** A condition the words cannot say, as the custom field edits it: its SQL as written. */
export function customConditionWords(condition: QueryCondition): ConditionWords {
  return { field: CUSTOM_FIELD_KEY, op: "sql", value: condition.text };
}

/** Why the words cannot be printed yet; undefined when they can. */
export function describeConditionProblem(words: ConditionWords): string | undefined {
  const field = conditionField(words.field);
  if (field.key === CUSTOM_FIELD_KEY && !words.value.trim()) return "Write the condition in SQL.";
  if (field.key === EVALUATION_FIELD_KEY) return describeEvaluationProblem(words);
  if (field.key === CONVERSATION_ENDED_FIELD_KEY || field.key === "error") return undefined;
  if (isApplicationField(field.key)) return undefined;
  if (field.key === "tool" && !words.value.trim()) return "Name the tool.";
  if (field.needsKey && !(words.key ?? "").trim()) return "Name the metadata key.";
  if (field.needsKey && !/^[\w.-]*$/.test((words.key ?? "").trim())) {
    return "A metadata key holds letters, digits, dots, dashes and underscores.";
  }
  return describeValueProblem({ field, value: words.value.trim() });
}

function describeValueProblem({
  field,
  value,
}: {
  field: ConditionField;
  value: string;
}): string | undefined {
  if (!value) return "Write a value.";
  if (field.numeric && !/^\d+(\.\d+)?$/.test(value)) return "Write a number.";
  if (field.key === "turns" && !/^\d+$/.test(value)) return "Write a whole number.";
  return undefined;
}

function describeEvaluationProblem(words: ConditionWords): string | undefined {
  if (!(words.key ?? "").trim()) return "Pick an evaluation.";
  if (words.op === "=" && !words.value.trim()) return "Write the answer it gave.";
  return undefined;
}

/** Which input the problem is about: the metadata key or the value. */
export function detectProblemInput(words: ConditionWords): "key" | "value" | undefined {
  const key = (words.key ?? "").trim();
  if (words.field === EVALUATION_FIELD_KEY && !key) return "key";
  if (conditionField(words.field).needsKey && !/^[\w.-]+$/.test(key)) return "key";
  return describeConditionProblem(words) === undefined ? undefined : "value";
}

/** Whether a condition keeps only the live application's traffic. */
export function isApplicationCondition(condition: QueryCondition): boolean {
  const words = parseConditionWords(condition);
  return words !== undefined && isApplicationField(words.field);
}

/**
 * The token text of a condition: its words, or one name for a condition the editor cannot say.
 * `nameOf` names the evaluation a condition on another evaluation's result reads.
 */
export function conditionLabel(
  condition: QueryCondition,
  nameOf: (id: string) => string | undefined = () => undefined,
): string {
  const words = parseConditionWords(condition);
  if (words?.field === EVALUATION_FIELD_KEY) {
    const name = nameOf(words.key ?? "") ?? words.key ?? "";
    return words.op === "=" ? `${name} is ${words.value}` : `${name} ${words.op}`;
  }
  if (words?.field === CONVERSATION_ENDED_FIELD_KEY) return "Conversation ended";
  if (words?.field === "error") return "Had an error";
  if (words && isApplicationField(words.field)) return APPLICATION_TRAFFIC_WORDS;
  if (words) {
    const field = conditionField(words.field);
    const subject = isMetadataField(words.field) ? `Metadata ${words.key ?? ""}` : field.label;
    const value = words.field === "cost" ? `$${words.value}` : words.value;
    return `${subject} ${words.op} ${value}`;
  }
  return KIND_LABELS[condition.kind];
}

/** A vocabulary condition the editor cannot put in words still names what it is about. */
const KIND_LABELS: Readonly<Record<MonitorConditionKind, string>> = {
  attribute: "Attribute condition",
  trace_field: "Trace condition",
  model: "Model condition",
  text_contains: "Text search",
  span: "Span condition",
  evaluation: "After another evaluation",
  period: "In the batch window",
  custom: "Custom condition",
};

/** The source a variable's expression was picked from, when it is one the menu offers. */
export function detectVariableSource(
  variable: QueryVariable,
  level: EditorLevel = "trace",
): VariableSourceOption | undefined {
  const expression = variable.expression.replace(/\s+/g, " ").trim();
  return variableSourcesFor(level).find((source) => source.expression === expression);
}

const SOURCE_WORDS: Readonly<Record<VariableSourceKey, string>> = {
  input: "the input",
  output: "the output",
  trace: "the trace as readable text",
  tools: "the tools called",
  conversation: "the conversation",
  thread: "the conversation with tools",
  first_message: "the first message",
  last_trace: "the last trace",
};

/** The whole trace's counterpart: every turn of the conversation, with the tools it called. */
const WHOLE_CONVERSATION = {
  name: "conversation",
  expression: "llm_readable_thread(ConversationId, 8000)",
};

function isWholeConversation({ name, expression }: QueryVariable): boolean {
  return name === WHOLE_CONVERSATION.name && expression === WHOLE_CONVERSATION.expression;
}

/** How the sentence reads a variable: "the input", "the trace as readable text as digest". */
export function variableLabel(variable: QueryVariable, level: EditorLevel = "trace"): string {
  const words = describeVariableSource(variable, level);
  if (!words) return `${variable.expression} as ${variable.name}`;
  const source = detectVariableSource(variable, level);
  const isOwnName = variable.name === source?.key || isWholeConversation(variable);
  return isOwnName ? words : `${words} as ${variable.name}`;
}

/** What a variable reads in the customer's words, or undefined for an expression they wrote. */
export function describeVariableSource(
  variable: QueryVariable,
  level: EditorLevel = "trace",
): string | undefined {
  const spanOutput = parseSpanOutput(variable.expression);
  if (spanOutput) {
    const at = spanOutput.path === "$" ? "" : ` at ${spanOutput.path}`;
    return `the ${spanOutput.spanName} output${at}`;
  }
  const source = detectVariableSource(variable, level);
  return source ? SOURCE_WORDS[source.key] : undefined;
}

/** The first of `base`, `base_2`, `base_3` no variable holds. */
export function freeVariableName(
  base: string,
  variables: readonly QueryVariable[],
  reserved: readonly string[] = [],
): string {
  const taken = new Set([...variables.map((variable) => variable.name), ...reserved]);
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}

/** A selection's expression without its trailing alias, written with AS or without it. */
export function expressionOf({ text, name }: { text: string; name: string }): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alias = new RegExp(String.raw`\s(?:AS\s+)?[\x60"]?${escaped}[\x60"]?$`, "i");
  return text.trimEnd().replace(alias, "").trim();
}

/** The parts of a statement as describe planned it; a batch's window bounds are not parts. */
export function partsFromPlan(plan: MonitorMatchPlan): QueryParts {
  return {
    conditions: plan.conditions
      .filter((condition) => !isPeriodCondition(condition.text))
      .map((condition) => ({
        text: condition.text,
        kind: condition.kind,
      })),
    variables: plan.variables.map((variable) => ({
      name: variable.name,
      expression: expressionOf({ text: variable.text, name: variable.name }),
    })),
  };
}

/** A statement's text for comparing: spacing, letter case and a trailing semicolon set aside. */
function comparable(statement: string): string {
  return statement
    .replace(/;\s*$/, "")
    .replace(/\s+/g, " ")
    .replace(/\(\s/g, "(")
    .replace(/\s\)/g, ")")
    .replace(/\s*,\s*/g, ", ")
    .trim()
    .toUpperCase();
}

/**
 * Whether printing the parts gives back the statement, so an edit in words keeps all of it. A
 * GROUP BY, ORDER BY, comment or unaliased selection is not in the parts and would be dropped.
 */
export function printsBack({
  statement,
  parts,
  level = "trace",
  isBatch = false,
}: {
  statement: string;
  parts: QueryParts;
  level?: EditorLevel;
  isBatch?: boolean;
}): boolean {
  const typed = comparable(statement);
  const printed = [
    printStatement(parts, level, { isBatch }),
    printLines({ parts, level, isBatch, wrap: (text) => text.trim() }),
  ];
  return printed.some((candidate) => comparable(candidate) === typed);
}

/** Whether the first parenthesis closes at the very end; quotes and comments are already masked. */
function isWrapped(masked: string): boolean {
  if (!masked.startsWith("(")) return false;
  let depth = 0;
  for (let index = 0; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index === masked.length - 1;
    }
  }
  return false;
}

/** The end of the comment opening at `index`, or undefined when none opens there. */
function commentEnd({ text, index }: { text: string; index: number }) {
  const pair = text.slice(index, index + 2);
  if (pair === "--" || text[index] === "#") {
    const newline = text.indexOf("\n", index);
    return { end: newline === -1 ? text.length : newline, isLine: true };
  }
  if (pair !== "/*") return undefined;
  const close = text.indexOf("*/", index + 2);
  return { end: close === -1 ? text.length : close + 2, isLine: false };
}

/**
 * The text with every quoted part (string, backtick or double-quoted identifier) emptied and
 * every comment dropped, and whether a line comment was among them.
 */
function outsideQuotes(text: string): { masked: string; hasLineComment: boolean } {
  let masked = "";
  let hasLineComment = false;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const comment = quote === undefined ? commentEnd({ text, index }) : undefined;
    if (comment) {
      hasLineComment ||= comment.isLine;
      index = comment.end - 1;
    } else if (quote === undefined) {
      if (char === "'" || char === "`" || char === '"') quote = char;
      masked += char;
    } else if (char === "\\") index += 1;
    else if (char === quote) {
      quote = undefined;
      masked += char;
    }
  }
  return { masked: masked.trim(), hasLineComment };
}

/**
 * A condition holding an OR is wrapped, so ANDing it with the others keeps its meaning. After a
 * line comment the closing parenthesis goes on its own line, out of the comment's reach.
 */
function andSafe(text: string): string {
  const trimmed = text.trim();
  const { masked, hasLineComment } = outsideQuotes(trimmed);
  const holdsOr = /\bOR\b/i.test(masked);
  if (!holdsOr || isWrapped(masked)) return trimmed;
  return hasLineComment ? `(${trimmed}\n)` : `(${trimmed})`;
}

/**
 * The statement the parts print to: TraceId first, each variable aliased, conditions ANDed. A
 * conversation-level one reads the `conversations` view and outputs ConversationId (ADR-260); a
 * batch's WHERE starts with its window's bounds (ADR-261).
 */
export function printStatement(
  parts: QueryParts,
  level: EditorLevel = "trace",
  { isBatch = false }: { isBatch?: boolean } = {},
): string {
  return printLines({ parts, level, isBatch, wrap: andSafe });
}

function printLines({
  parts,
  level,
  isBatch,
  wrap,
}: {
  parts: QueryParts;
  level: EditorLevel;
  isBatch: boolean;
  wrap: (text: string) => string;
}) {
  return printMonitorQuery({
    item: level,
    variables: parts.variables,
    conditions: parts.conditions.map((condition) => wrap(condition.text)),
    isBatch,
  });
}

/** What a new online evaluation reads before anyone edits it: its live application's traces. */
export const DEFAULT_QUERY_PARTS: QueryParts = {
  conditions: [applicationTrafficOf("trace")],
  variables: MONITOR_DEFAULT_VARIABLES.trace,
};

/** What a new conversation-level evaluation reads: the whole conversation. */
export const DEFAULT_CONVERSATION_QUERY_PARTS: QueryParts = {
  conditions: [applicationTrafficOf("conversation")],
  variables: MONITOR_DEFAULT_VARIABLES.conversation,
};

export function defaultPartsFor(level: EditorLevel): QueryParts {
  return level === "conversation" ? DEFAULT_CONVERSATION_QUERY_PARTS : DEFAULT_QUERY_PARTS;
}

/**
 * The parts a level change starts from when no statement is written. Only a new evaluation gets the
 * default conditions: a saved one never had them, so it would judge less.
 */
export function unreadPartsFor({
  level,
  isSaved,
}: {
  level: EditorLevel;
  isSaved: boolean;
}): QueryParts {
  const parts = defaultPartsFor(level);
  return isSaved ? { ...parts, conditions: [] } : parts;
}

/** Whether all a statement reads is the whole trace, under the name the menu gives it. */
function readsWholeTraceOnly(variables: readonly QueryVariable[]): boolean {
  const [only, ...others] = variables;
  if (only === undefined || others.length > 0) return false;
  return only.name === "trace" && detectVariableSource(only, "trace")?.key === "trace";
}

/**
 * The parts a statement keeps when its level changes: the conditions the new level offers and
 * the variables its menu reads; with no variable left, the level's default ones. One that reads
 * only the whole trace reads the whole conversation with its tools, not the trace that ended it.
 */
export function partsForLevel({
  parts,
  level,
}: {
  parts: QueryParts;
  level: EditorLevel;
}): QueryParts {
  const conditions = parts.conditions.flatMap((condition) => {
    const words = parseConditionWords(condition);
    if (words === undefined) return [];
    if (isApplicationField(words.field)) return [applicationTrafficOf(level)];
    if (isMetadataField(words.field)) {
      return [printCondition({ ...words, field: METADATA_FIELD_KEYS[level] })];
    }
    return isFieldInScope({ key: words.field, scope: level }) ? [condition] : [];
  });
  if (level === "conversation" && readsWholeTraceOnly(parts.variables)) {
    return { conditions, variables: [WHOLE_CONVERSATION] };
  }
  const variables = parts.variables.filter(
    (variable) => detectVariableSource(variable, level) !== undefined,
  );
  return {
    conditions,
    variables: variables.length > 0 ? variables : defaultPartsFor(level).variables,
  };
}

/**
 * The parts a level change keeps: every one when the item stays (only batching changes), else
 * the ones the other item can read.
 */
export function partsAcrossLevels({
  parts,
  from,
  to,
}: {
  parts: QueryParts;
  from: EditorLevel;
  to: EditorLevel;
}): QueryParts {
  return from === to ? parts : partsForLevel({ parts, level: to });
}

/** The parts with one condition put at `index`, or added at the end when `index` is absent. */
export function withCondition({
  parts,
  condition,
  index,
}: {
  parts: QueryParts;
  condition: QueryCondition;
  index?: number;
}): QueryParts {
  const conditions = [...parts.conditions];
  if (index === undefined) conditions.push(condition);
  else conditions.splice(index, 1, condition);
  return { ...parts, conditions };
}

export function withoutCondition({
  parts,
  index,
}: {
  parts: QueryParts;
  index: number;
}): QueryParts {
  return { ...parts, conditions: parts.conditions.filter((_, at) => at !== index) };
}

/** The parts reading one more source, under the source's name or the next free one. */
export function withVariable({
  parts,
  source,
}: {
  parts: QueryParts;
  source: VariableSourceKey;
}): QueryParts {
  const sources: readonly VariableSourceOption[] = [
    ...VARIABLE_SOURCES,
    ...CONVERSATION_VARIABLE_SOURCES,
  ];
  const picked = sources.find((option) => option.key === source) ?? VARIABLE_SOURCES[0];
  const name = freeVariableName(picked.key, parts.variables);
  return { ...parts, variables: [...parts.variables, { name, expression: picked.expression }] };
}

/** The parts reading one more span output, under the path's last key or the span's name. */
export function withSpanOutputVariable({
  parts,
  words,
  reserved = [],
}: {
  parts: QueryParts;
  words: SpanOutputWords;
  /** Names the judge already reads from somewhere else, such as an upstream result. */
  reserved?: readonly string[];
}): QueryParts {
  const name = freeVariableName(spanOutputBaseName(words), parts.variables, reserved);
  return {
    ...parts,
    variables: [...parts.variables, { name, expression: printSpanOutput(words) }],
  };
}

/** The parts without the variable at `index`; another variable under the same name stays. */
export function withoutVariable({
  parts,
  index,
}: {
  parts: QueryParts;
  index: number;
}): QueryParts {
  return { ...parts, variables: parts.variables.filter((_, at) => at !== index) };
}

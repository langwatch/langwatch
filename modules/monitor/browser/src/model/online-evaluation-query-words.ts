/**
 * The words the editor's What to evaluate section shows for one LangWatchQL statement, and the
 * printer that turns edits made in Plain words or Variables back into that statement. Pure:
 * the parse itself comes from monitor.describeQuery. ADR-235.
 */
import type { MonitorConditionKind, MonitorMatchPlan } from "@langwatch/monitor-contract";

/** One top-level AND condition of the WHERE, as source text, with its vocabulary kind. */
export type QueryCondition = Readonly<{ text: string; kind: MonitorConditionKind }>;

/** One aliased selection: what the judge reads as `{{name}}`. */
export type QueryVariable = Readonly<{ name: string; expression: string }>;

/** The parts the sentence and the rows are drawn from. */
export type QueryParts = Readonly<{
  conditions: readonly QueryCondition[];
  variables: readonly QueryVariable[];
}>;

/** The fields a condition can be written on from Plain words or Variables. */
export const CONDITION_FIELDS = [
  { key: "metadata", label: "Metadata", ops: ["=", "!="], numeric: false, needsKey: true },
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
  { key: "custom", label: "Custom condition", ops: ["sql"], numeric: false, needsKey: false },
] as const;

/** The field written as SQL, offered only where the project runs the micro-batch (ADR-246). */
export const CUSTOM_FIELD_KEY = "custom" as const;

/** The field on another evaluation's result, offered only where the micro-batch runs (ADR-254). */
export const EVALUATION_FIELD_KEY = "evaluation" as const;

/** The field that takes no value: the trace either ended its conversation or did not. */
export const CONVERSATION_ENDED_FIELD_KEY = "conversation_ended" as const;

/** The fields offered where the micro-batch runs, and nowhere else (ADR-246, ADR-254). */
const MICROBATCH_FIELD_KEYS: readonly string[] = [CUSTOM_FIELD_KEY, EVALUATION_FIELD_KEY];

/** Whether a field is offered only where the micro-batch runs. */
export function isMicrobatchField(key: ConditionFieldKey): boolean {
  return MICROBATCH_FIELD_KEYS.includes(key);
}

/** The fields the condition form offers, by whether the project runs the micro-batch. */
export function offeredConditionFields({ isMicrobatchOn }: { isMicrobatchOn: boolean }) {
  return CONDITION_FIELDS.filter(
    (field) => isMicrobatchOn || !MICROBATCH_FIELD_KEYS.includes(field.key),
  );
}

export type ConditionFieldKey = (typeof CONDITION_FIELDS)[number]["key"];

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

export function conditionField(key: ConditionFieldKey) {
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

export type VariableSourceKey = (typeof VARIABLE_SOURCES)[number]["key"];

const STRING = String.raw`'((?:[^'\\]|\\.)*)'`;
const OPERATOR = String.raw`(=|!=|<>|>=|<=|>|<)`;
const NUMBER = String.raw`(-?\d+(?:\.\d+)?)`;

/** Escapes the printer writes back the same way; any other one keeps a condition out of words. */
const PRINTED_ESCAPES = /^(?:[^\\]|\\[\\'])*$/;

/** Reads a ClickHouse string literal's body back to its value. */
function unquote(body: string): string {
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
export function readSpanOutput(expression: string): SpanOutputWords | undefined {
  const match = new RegExp(
    String.raw`^span_output\(\s*TraceId\s*,\s*${STRING}\s*,\s*${STRING}\s*\)$`,
  ).exec(expression.trim());
  if (!match) return undefined;
  return { spanName: unquote(match[1] ?? ""), path: unquote(match[2] ?? "") };
}

/** What stops a span output from being written; the server checks the path's grammar. */
export function spanOutputProblem(words: SpanOutputWords): string | undefined {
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
    .replace(/_+$/, "");
  return name === "" ? "span_output" : name;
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
};

/** The condition as a field, operator and value; undefined when its form could not write it. */
export function conditionWords(condition: QueryCondition): ConditionWords | undefined {
  const literals = condition.text.match(new RegExp(STRING, "g")) ?? [];
  const isReprintable = literals.every((literal) => PRINTED_ESCAPES.test(literal.slice(1, -1)));
  if (!isReprintable || /[\r\n]/.test(literals.join(""))) return undefined;
  const words = readCondition(condition);
  if (!words) return undefined;
  const offered: readonly string[] = conditionField(words.field).ops;
  const isWritable = offered.includes(words.op) && conditionWordsProblem(words) === undefined;
  return isWritable ? words : undefined;
}

function readCondition(condition: QueryCondition): ConditionWords | undefined {
  const text = condition.text.trim();
  const metadata = new RegExp(
    String.raw`^Attributes\['metadata\.([^']+)'\]\s*${OPERATOR}\s*${STRING}$`,
  ).exec(text);
  if (metadata) {
    const [, key = "", op = "=", value = ""] = metadata;
    if (!/^[\w.-]+$/.test(key)) return undefined;
    return { field: "metadata", key, op: normaliseOp(op), value: unquote(value) };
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
  return readSpanCondition(text) ?? readEvaluationCondition(text);
}

/** A condition on the trace's spans: a span name, a tool called or the conversation's end. */
function readSpanCondition(text: string): ConditionWords | undefined {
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
function readEvaluationCondition(text: string): ConditionWords | undefined {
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

/** The condition text the words print to; the inverse of `conditionWords`. */
export function printCondition(words: ConditionWords): QueryCondition {
  const value = conditionField(words.field).numeric ? words.value.trim() : words.value;
  switch (words.field) {
    case "metadata":
      return {
        kind: "attribute",
        text: `Attributes[${quoteLiteral(`metadata.${(words.key ?? "").trim()}`)}] ${words.op} ${quoteLiteral(value)}`,
      };
    case "model":
      return { kind: "model", text: `has(Models, ${quoteLiteral(value)})` };
    case "trace_name":
      return { kind: "trace_field", text: `TraceName ${words.op} ${quoteLiteral(value)}` };
    case "cost":
    case "duration":
      return { kind: "trace_field", text: `${COLUMN_OF[words.field]} ${words.op} ${value}` };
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
export function conditionWordsProblem(words: ConditionWords): string | undefined {
  const field = conditionField(words.field);
  if (field.key === CUSTOM_FIELD_KEY && !words.value.trim()) return "Write the condition in SQL.";
  if (field.key === EVALUATION_FIELD_KEY) return evaluationWordsProblem(words);
  if (field.key === CONVERSATION_ENDED_FIELD_KEY) return undefined;
  if (field.key === "tool" && !words.value.trim()) return "Name the tool.";
  if (field.needsKey && !(words.key ?? "").trim()) return "Name the metadata key.";
  if (field.needsKey && !/^[\w.-]*$/.test((words.key ?? "").trim())) {
    return "A metadata key holds letters, digits, dots, dashes and underscores.";
  }
  if (!words.value.trim()) return "Write a value.";
  if (field.numeric && !/^\d+(\.\d+)?$/.test(words.value.trim())) return "Write a number.";
  return undefined;
}

function evaluationWordsProblem(words: ConditionWords): string | undefined {
  if (!(words.key ?? "").trim()) return "Pick an evaluation.";
  if (words.op === "=" && !words.value.trim()) return "Write the answer it gave.";
  return undefined;
}

/** Which input the problem is about: the metadata key or the value. */
export function conditionWordsProblemInput(words: ConditionWords): "key" | "value" | undefined {
  const key = (words.key ?? "").trim();
  if (words.field === EVALUATION_FIELD_KEY && !key) return "key";
  if (conditionField(words.field).needsKey && !/^[\w.-]+$/.test(key)) return "key";
  return conditionWordsProblem(words) === undefined ? undefined : "value";
}

/**
 * The token text of a condition: its words, or one name for a condition the editor cannot say.
 * `nameOf` names the evaluation a condition on another evaluation's result reads.
 */
export function conditionLabel(
  condition: QueryCondition,
  nameOf: (id: string) => string | undefined = () => undefined,
): string {
  const words = conditionWords(condition);
  if (words?.field === EVALUATION_FIELD_KEY) {
    const name = nameOf(words.key ?? "") ?? words.key ?? "";
    return words.op === "=" ? `${name} is ${words.value}` : `${name} ${words.op}`;
  }
  if (words?.field === CONVERSATION_ENDED_FIELD_KEY) return "Conversation ended";
  if (words) {
    const field = conditionField(words.field);
    const subject = words.field === "metadata" ? `Metadata ${words.key ?? ""}` : field.label;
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
export function variableSource(variable: QueryVariable) {
  const expression = variable.expression.replace(/\s+/g, " ").trim();
  return VARIABLE_SOURCES.find((source) => source.expression === expression);
}

const SOURCE_WORDS: Readonly<Record<VariableSourceKey, string>> = {
  input: "the input",
  output: "the output",
  trace: "the trace as readable text",
  tools: "the tools called",
};

/** How the sentence reads a variable: "the input", "the trace as readable text as digest". */
export function variableLabel(variable: QueryVariable): string {
  const words = variableSourceWords(variable);
  if (!words) return `${variable.expression} as ${variable.name}`;
  const source = variableSource(variable);
  return source && variable.name === source.key ? words : `${words} as ${variable.name}`;
}

/** What a variable reads in the customer's words, or undefined for an expression they wrote. */
export function variableSourceWords(variable: QueryVariable): string | undefined {
  const spanOutput = readSpanOutput(variable.expression);
  if (spanOutput) {
    const at = spanOutput.path === "$" ? "" : ` at ${spanOutput.path}`;
    return `the ${spanOutput.spanName} output${at}`;
  }
  const source = variableSource(variable);
  return source ? SOURCE_WORDS[source.key] : undefined;
}

/** The first of `base`, `base_2`, `base_3` no variable holds. */
export function freeVariableName(base: string, variables: readonly QueryVariable[]): string {
  const taken = new Set(variables.map((variable) => variable.name));
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}

/** A selection's expression without its trailing alias, written with AS or without it. */
export function expressionOf({ text, name }: { text: string; name: string }): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alias = new RegExp(String.raw`\s+(?:AS\s+)?[\x60"]?${escaped}[\x60"]?\s*$`, "i");
  return text.replace(alias, "").trim();
}

/** The parts of a statement as describe planned it. */
export function partsFromPlan(plan: MonitorMatchPlan): QueryParts {
  return {
    conditions: plan.conditions.map((condition) => ({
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
export function printsBack({ statement, parts }: { statement: string; parts: QueryParts }) {
  const typed = comparable(statement);
  const printed = [printStatement(parts), printLines({ parts, wrap: (text) => text.trim() })];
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

/** The statement the parts print to: TraceId first, each variable aliased, conditions ANDed. */
export function printStatement(parts: QueryParts): string {
  return printLines({ parts, wrap: andSafe });
}

function printLines({ parts, wrap }: { parts: QueryParts; wrap: (text: string) => string }) {
  const selections = [
    "TraceId",
    ...parts.variables.map((variable) => `${variable.expression} AS ${variable.name}`),
  ];
  const lines = [`SELECT ${selections.join(",\n  ")}`, "FROM traces"];
  parts.conditions.forEach((condition, index) => {
    lines.push(`${index === 0 ? "WHERE" : "  AND"} ${wrap(condition.text)}`);
  });
  return lines.join("\n");
}

/** What a new online evaluation reads before anyone edits it. */
export const DEFAULT_QUERY_PARTS: QueryParts = {
  conditions: [],
  variables: [
    { name: "input", expression: "CapturedInput" },
    { name: "output", expression: "CapturedOutput" },
  ],
};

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
  const picked = VARIABLE_SOURCES.find((option) => option.key === source) ?? VARIABLE_SOURCES[0];
  const name = freeVariableName(picked.key, parts.variables);
  return { ...parts, variables: [...parts.variables, { name, expression: picked.expression }] };
}

/** The parts reading one more span output, under the path's last key or the span's name. */
export function withSpanOutputVariable({
  parts,
  words,
}: {
  parts: QueryParts;
  words: SpanOutputWords;
}): QueryParts {
  const name = freeVariableName(spanOutputBaseName(words), parts.variables);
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

/**
 * The Variables rows as the shared mapping picker draws them: each variable a name mapped to a
 * source the level offers, or to the expression it reads when no source names it. Renaming a
 * variable renames its alias in the statement. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import type {
  AvailableSource,
  FieldMapping,
  NestedField,
} from "@langwatch/design-system/variable-mapping";
import {
  type EditorLevel,
  freeVariableName,
  parseSpanOutput,
  printSpanOutput,
  type QueryParts,
  type QueryVariable,
  quoteLiteral,
  variableSourcesFor,
} from "@langwatch/monitor-contract/draft";

/** The one source the picker offers: what a trace, or a conversation, can be read as. */
export const VARIABLE_SOURCE_ID = "trace";

/** What the project's recent traces hold that a variable can read: span names and metadata keys. */
export type ProjectFields = Readonly<{
  spanNames: readonly string[];
  metadataKeys: readonly string[];
}>;

export const NO_PROJECT_FIELDS: ProjectFields = { spanNames: [], metadataKeys: [] };

/** A field read by one fixed expression, beyond the sources the variable menu offers. */
type FixedField = Readonly<{ key: string; label: string; expression: string }>;

const TRACE_EXTRA_FIELDS: readonly FixedField[] = [
  { key: "trace_name", label: "Trace name", expression: "TraceName" },
];

const CONVERSATION_EXTRA_FIELDS: readonly FixedField[] = [
  { key: "user_id", label: "User ID", expression: "UserId" },
  { key: "customer_id", label: "Customer ID", expression: "CustomerId" },
  { key: "turns", label: "Turns", expression: "TraceCount" },
];

/** Every field a level reads by one fixed expression, the menu's sources first. */
function fixedFieldsOf(level: EditorLevel): readonly FixedField[] {
  const extras = level === "conversation" ? CONVERSATION_EXTRA_FIELDS : TRACE_EXTRA_FIELDS;
  return [...variableSourcesFor(level), ...extras];
}

/** A metadata key a statement can read safely as a map key. */
const METADATA_KEY = /^[\w.-]+$/;

const METADATA_EXPRESSION = /^Attributes\['metadata\.([\w.-]+)'\]$/;

/** `Attributes['metadata.<key>']`, how a trace's custom metadata value is read. */
function metadataExpressionOf(key: string): string {
  return `Attributes[${quoteLiteral(`metadata.${key}`)}]`;
}

/** The Metadata field: one child per key the project's traces carry. */
function metadataFieldsOf(keys: readonly string[]): NestedField[] {
  if (keys.length === 0) return [];
  const children = keys.map((key): NestedField => ({ name: key, type: "str" }));
  return [{ name: "metadata", label: "Metadata", type: "dict", children }];
}

/** The Spans field: each span name the project's traces carry, then its output. */
function spanFieldsOf(spanNames: readonly string[]): NestedField[] {
  if (spanNames.length === 0) return [];
  const children = spanNames.map((spanName): NestedField => ({
    name: spanName,
    type: "dict",
    children: [{ name: "output", label: "Output", type: "str" }],
  }));
  return [{ name: "spans", label: "Spans", type: "list", children }];
}

/**
 * The picker's source for a level, as complete as the dataset mapping: the level's fixed fields,
 * then at trace level each metadata key and, where the micro-batch runs, each span's output.
 */
export function variableMappingSourcesOf({
  level,
  fields = NO_PROJECT_FIELDS,
  offersSpanOutputs = false,
}: {
  level: EditorLevel;
  fields?: ProjectFields;
  /** A span's output never runs on the arriving trace, so only the micro-batch reads it. */
  offersSpanOutputs?: boolean;
}): AvailableSource[] {
  const fixed = fixedFieldsOf(level).map((field): NestedField => ({
    name: field.key,
    label: field.label,
    type: "str",
  }));
  const isTrace = level === "trace";
  const metadataKeys = isTrace ? fields.metadataKeys.filter((key) => METADATA_KEY.test(key)) : [];
  const spanNames = isTrace && offersSpanOutputs ? fields.spanNames : [];
  const name = level === "conversation" ? "Conversation" : "Trace";
  return [
    {
      id: VARIABLE_SOURCE_ID,
      name,
      type: "custom",
      fields: [...fixed, ...metadataFieldsOf(metadataKeys), ...spanFieldsOf(spanNames)],
    },
  ];
}

/** The picker path an expression reads, when one of the level's fields reads it. */
function pathOfExpression({
  expression,
  level,
}: {
  expression: string;
  level: EditorLevel;
}): string[] | undefined {
  const trimmed = expression.trim();
  const normalised = trimmed.replace(/\s+/g, " ");
  const fixed = fixedFieldsOf(level).find((field) => field.expression === normalised);
  if (fixed) return [fixed.key];
  if (level !== "trace") return undefined;
  const metadataKey = METADATA_EXPRESSION.exec(normalised)?.[1];
  if (metadataKey !== undefined) return ["metadata", metadataKey];
  const span = parseSpanOutput(trimmed);
  return span?.path === "$" ? ["spans", span.spanName, "output"] : undefined;
}

/** The expression a picker path reads at a level; undefined for a path no field names. */
function expressionOfPath({
  path,
  level,
}: {
  path: readonly string[];
  level: EditorLevel;
}): string | undefined {
  const [head, key, leaf] = path;
  if (path.length === 1) {
    return fixedFieldsOf(level).find((field) => field.key === head)?.expression;
  }
  if (level !== "trace" || key === undefined) return undefined;
  if (head === "metadata" && path.length === 2 && METADATA_KEY.test(key)) {
    return metadataExpressionOf(key);
  }
  if (head === "spans" && leaf === "output" && path.length === 3) {
    return printSpanOutput({ spanName: key, path: "$" });
  }
  return undefined;
}

/** A variable's mapping: the field it reads, or its expression as a typed value. */
export function variableMappingOf({
  variable,
  level,
}: {
  variable: QueryVariable;
  level: EditorLevel;
}): FieldMapping {
  const path = pathOfExpression({ expression: variable.expression, level });
  return path
    ? { type: "source", sourceId: VARIABLE_SOURCE_ID, path }
    : { type: "value", value: variable.expression };
}

/** The expression that reads the level's field called `name`; undefined when it has none. */
export function fieldExpressionOf({
  name,
  level,
}: {
  name: string;
  level: EditorLevel;
}): string | undefined {
  return expressionOfPath({ path: [name], level });
}

/** The names prompts give the item's texts, by the field each one usually means. */
const USUAL_NAMES: Readonly<Record<EditorLevel, Readonly<Record<string, string>>>> = {
  trace: {
    question: "input",
    query: "input",
    request: "input",
    user_input: "input",
    user_message: "input",
    answer: "output",
    response: "output",
    completion: "output",
    actual_output: "output",
    tool_calls: "tools",
    tools_called: "tools",
  },
  conversation: {
    input: "first_message",
    question: "first_message",
    user_input: "first_message",
    output: "last_trace",
    answer: "last_trace",
    response: "last_trace",
    messages: "conversation",
    transcript: "conversation",
    history: "conversation",
  },
};

/** The expression a variable of this name usually reads; undefined for a name with no usual one. */
function usualExpressionOf({
  name,
  level,
}: {
  name: string;
  level: EditorLevel;
}): string | undefined {
  const field = USUAL_NAMES[level][name.toLowerCase()] ?? name;
  return fieldExpressionOf({ name: field, level });
}

/** The parts also reading each name from its usual field; undefined when one name has none. */
export function withUsualVariables({
  parts,
  names,
  level,
}: {
  parts: QueryParts;
  names: readonly string[];
  level: EditorLevel;
}): QueryParts | undefined {
  const added = names.map((name) => ({ name, expression: usualExpressionOf({ name, level }) }));
  if (!added.every((variable): variable is QueryVariable => variable.expression !== undefined)) {
    return undefined;
  }
  return { ...parts, variables: [...parts.variables, ...added] };
}

/** What a variable reads in a word or two: its field's name, or its expression. */
export function fieldLabelOf({
  variable,
  level,
}: {
  variable: QueryVariable;
  level: EditorLevel;
}): string {
  const path = pathOfExpression({ expression: variable.expression, level });
  if (!path) return variable.expression;
  const [head, key] = path;
  if (key === undefined) {
    return fixedFieldsOf(level).find((field) => field.key === head)?.label ?? variable.expression;
  }
  return head === "spans" ? `${key} output` : key;
}

/** The parts with the variable called `name` reading an expression, added when it is not there. */
export function withVariableReading({
  parts,
  name,
  expression,
}: {
  parts: QueryParts;
  name: string;
  expression: string;
}): QueryParts {
  if (parts.variables.some((variable) => variable.name === name)) {
    return withVariableExpression({ parts, name, expression });
  }
  return { ...parts, variables: [...parts.variables, { name, expression }] };
}

/** The expression a picked mapping reads; undefined when the mapping names nothing readable. */
export function expressionOfMapping({
  mapping,
  level,
}: {
  mapping: FieldMapping | undefined;
  level: EditorLevel;
}): string | undefined {
  if (mapping === undefined) return undefined;
  if (mapping.type === "value") {
    const expression = mapping.value.trim();
    return expression.length > 0 ? expression : undefined;
  }
  return expressionOfPath({ path: mapping.path, level });
}

/** A variable name from a picker path: the field, the metadata key or the span's name. */
function variableNameOfPath(path: readonly string[]): string {
  const isNested = path[0] === "metadata" || path[0] === "spans";
  const raw = (isNested ? path[1] : path[0]) ?? "";
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z_]+/, "")
    .replace(/_+$/, "");
  return name === "" ? "variable" : name;
}

/** The names the judge reads from the evaluation this one runs after. */
export const UPSTREAM_VARIABLE_NAMES = ["upstream_result", "upstream_details"] as const;

/** The parts reading one more variable from a picked mapping; the parts as they were otherwise. */
export function withMappedVariable({
  parts,
  mapping,
  level,
  reserved = [],
}: {
  parts: QueryParts;
  mapping: FieldMapping;
  level: EditorLevel;
  /** Names the judge already reads from somewhere else, such as an upstream result. */
  reserved?: readonly string[];
}): QueryParts {
  const expression = expressionOfMapping({ mapping, level });
  if (expression === undefined) return parts;
  const base = mapping.type === "source" ? variableNameOfPath(mapping.path) : "variable";
  const name = freeVariableName(base, parts.variables, reserved);
  return { ...parts, variables: [...parts.variables, { name, expression }] };
}

/** The parts with the variable called `name` reading another expression. */
export function withVariableExpression({
  parts,
  name,
  expression,
}: {
  parts: QueryParts;
  name: string;
  expression: string;
}): QueryParts {
  return {
    ...parts,
    variables: parts.variables.map((variable) =>
      variable.name === name ? { ...variable, expression } : variable,
    ),
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why a variable cannot take this name, or undefined when it can. */
export function variableNameProblem({
  name,
  taken,
  reserved = [],
}: {
  name: string;
  /** The names the other variables hold. */
  taken: readonly string[];
  /** Names the judge already reads from somewhere else, such as an upstream result. */
  reserved?: readonly string[];
}): string | undefined {
  if (!IDENTIFIER.test(name)) {
    return "A variable name starts with a letter or an underscore, then letters, digits or underscores.";
  }
  if (taken.includes(name)) return `Another variable is already called ${name}.`;
  if (reserved.includes(name))
    return `${name} is already read from the evaluation this runs after.`;
  return undefined;
}

const STRING_LITERAL = /'(?:[^'\\]|\\.|'')*'/g;

/** Why a variable keeps its name: a condition reads it by that name, so a rename would break it. */
function readByConditionProblem({
  parts,
  name,
}: {
  parts: QueryParts;
  name: string;
}): string | undefined {
  const reads = new RegExp(`(?<![\\w.])[\`"]?${name}[\`"]?(?![\\w(])`);
  const isRead = parts.conditions.some((condition) =>
    reads.test(condition.text.replace(STRING_LITERAL, "''")),
  );
  return isRead
    ? `A condition reads ${name}, so change that condition before renaming it.`
    : undefined;
}

/**
 * The parts after the shared rows report their names: a removed row drops its variable, a renamed
 * one takes its new name, or the problem that keeps it from taking it.
 */
export function partsFromRowNames({
  parts,
  names,
  reserved = [],
}: {
  parts: QueryParts;
  /** The names in the rows' order, after one edit. */
  names: readonly string[];
  reserved?: readonly string[];
}): { parts: QueryParts; problem?: string } {
  if (names.length < parts.variables.length) {
    const kept = new Set(names);
    return {
      parts: { ...parts, variables: parts.variables.filter((v) => kept.has(v.name)) },
    };
  }
  const index = parts.variables.findIndex((variable, at) => names[at] !== variable.name);
  const next = names[index];
  if (index === -1 || next === undefined || names.length !== parts.variables.length) {
    return { parts };
  }
  const taken = parts.variables.filter((_, at) => at !== index).map((variable) => variable.name);
  const problem =
    variableNameProblem({ name: next, taken, reserved }) ??
    readByConditionProblem({ parts, name: parts.variables[index]?.name ?? "" });
  if (problem) return { parts, problem };
  return {
    parts: {
      ...parts,
      variables: parts.variables.map((variable, at) =>
        at === index ? { ...variable, name: next } : variable,
      ),
    },
  };
}

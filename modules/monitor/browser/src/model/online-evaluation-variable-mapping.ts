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
  variableSource,
  variableSourcesFor,
  type EditorLevel,
  type QueryParts,
  type QueryVariable,
} from "./online-evaluation-query-words.ts";

/** The one source the picker offers: what a trace, or a conversation, can be read as. */
export const VARIABLE_SOURCE_ID = "trace";

/** The picker's source for a level: its fields are the variable sources the menu offers. */
export function variableMappingSourcesOf(level: EditorLevel): AvailableSource[] {
  const fields: NestedField[] = variableSourcesFor(level).map((source) => ({
    name: source.key,
    label: source.label,
    type: "str",
  }));
  const name = level === "conversation" ? "Conversation" : "Trace";
  return [{ id: VARIABLE_SOURCE_ID, name, type: "custom", fields }];
}

/** A variable's mapping: the source it reads, or its expression as a typed value. */
export function variableMappingOf({
  variable,
  level,
}: {
  variable: QueryVariable;
  level: EditorLevel;
}): FieldMapping {
  const source = variableSource(variable, level);
  return source
    ? { type: "source", sourceId: VARIABLE_SOURCE_ID, path: [source.key] }
    : { type: "value", value: variable.expression };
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
  const key = mapping.path[0];
  return variableSourcesFor(level).find((source) => source.key === key)?.expression;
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

const QUOTED = /'(?:[^'\\]|\\.|'')*'|"(?:[^"]|"")*"/g;

/** Why a variable keeps its name: a condition reads it by that name, so a rename would break it. */
function readByConditionProblem({
  parts,
  name,
}: {
  parts: QueryParts;
  name: string;
}): string | undefined {
  const reads = new RegExp(`(?<![\\w.])\`?${name}\`?(?![\\w(])`);
  const isRead = parts.conditions.some((condition) =>
    reads.test(condition.text.replace(QUOTED, "''")),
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

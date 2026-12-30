/**
 * The parameter overrides of a run, as one line.
 * @see specs/features/agent-testing/run-dialog.feature
 */

import {
  displayOptionalValue,
  displayTypedValue,
  serializeOptionalTypedScalarValue,
} from "@langwatch/design-system/json-value-text";
import type { RunParameterValues, ScenarioParameterDefinition } from "@langwatch/scenario-contract";

/** The declared type of each named parameter, for reading typed values. */
export function parameterTypes(
  definitions: readonly ScenarioParameterDefinition[] | undefined,
): Map<string, ScenarioParameterDefinition["type"]> {
  return new Map(
    (definitions ?? [])
      .filter((definition) => definition.type !== undefined)
      .map((definition) => [definition.name, definition.type]),
  );
}

/**
 * The pairs a line holds, in the order they were written.
 */
export function parseParameterLine(line: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const fragment of line.split(",")) {
    const separator = fragment.indexOf("=");
    if (separator === -1) continue;
    const name = fragment.slice(0, separator).trim();
    if (!name) continue;
    pairs.push([name, fragment.slice(separator + 1).trim()]);
  }
  return pairs;
}

/**
 * The line a set of remembered values reads as.
 */
export function formatStoredParameterLine(values: RunParameterValues): string {
  return Object.entries(values)
    .map(([name, value]) => `${name}=${displayOptionalValue(value)}`)
    .join(", ");
}

/** A declaration as the line reads it; `defaultVaries` when the scenarios resolve it apart. */
export type LineParameterDefinition = ScenarioParameterDefinition & { defaultVaries?: boolean };

/** Two parameter values as the run compares them. */
function isSameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether a declared default may be written on the line: only when sending it gives the run
 * exactly what leaving it out gives. Its text must read back as the same value, it must be one
 * of its own options, and every scenario of the run must resolve the same default.
 */
export function defaultRidesOnLine(definition: LineParameterDefinition): boolean {
  const { name, defaultValue, type, options } = definition;
  if (definition.secret === true || definition.defaultVaries === true) return false;
  // No default writes `name=`, which sends nothing: the same as leaving it out.
  if (defaultValue === undefined) return true;
  if (options && options.length > 0 && !options.some((option) => isSameValue(option, defaultValue)))
    return false;
  const pairs = parseParameterLine(`${name}=${displayTypedValue({ value: defaultValue, type })}`);
  if (pairs.length !== 1) return false;
  const sent = serializeOptionalTypedScalarValue({ raw: pairs[0]![1], type });
  return isSameValue(sent, defaultValue);
}

/** The line a set of declared parameters starts on: every default that may ride on it, in order. */
export function formatParameterLine(definitions: readonly LineParameterDefinition[]): string {
  return definitions
    .filter(defaultRidesOnLine)
    .map(
      (definition) =>
        `${definition.name}=${displayTypedValue({
          value: definition.defaultValue,
          type: definition.type,
        })}`,
    )
    .join(", ");
}

/**
 * The line with the default of every declared parameter it does not name yet appended, so an
 * agent picked after the line was written still fills in what it declares.
 */
export function lineWithMissingDefaults({
  line,
  definitions,
}: {
  line: string;
  definitions: readonly LineParameterDefinition[];
}): string {
  const named = new Set(parseParameterLine(line).map(([name]) => name));
  const missing = formatParameterLine(
    definitions.filter((definition) => !named.has(definition.name)),
  );
  return [line, missing].filter((part) => part !== "").join(", ");
}

/**
 * What the run sends: the line, plus whatever was typed into the secret fields.
 */
export function toLineRunParameters({
  line,
  secretValues,
  definitions,
}: {
  line: string;
  /** The value typed for each secret parameter, keyed by name. */
  secretValues: Record<string, string>;
  /** The declarations in scope, for the type each value is read as. */
  definitions?: readonly ScenarioParameterDefinition[];
}): RunParameterValues | undefined {
  const parameters: RunParameterValues = {};
  const types = parameterTypes(definitions);

  for (const [name, raw] of parseParameterLine(line)) {
    const value = serializeOptionalTypedScalarValue({
      raw,
      type: types.get(name),
    });
    if (value === undefined) continue;
    parameters[name] = value;
  }

  // A secret keeps whatever was typed as text: a token of digits is still a
  // token, and the run refuses a secret that is not a string.
  for (const [name, typed] of Object.entries(secretValues)) {
    if (typed !== "") parameters[name] = typed;
  }

  return Object.keys(parameters).length > 0 ? parameters : undefined;
}

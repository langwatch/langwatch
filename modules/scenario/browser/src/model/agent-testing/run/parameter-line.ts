/**
 * The parameter overrides of a run, as one line.
 * @see specs/features/agent-testing/run-dialog.feature
 */

import {
  displayOptionalValue,
  displayTypedValue,
  serializeOptionalTypedScalarValue,
} from "@langwatch/design-system/json-value-text";
import {
  isJsonParameterValue,
  type RunParameterValues,
  type ScenarioParameterDefinition,
} from "@langwatch/scenario-contract";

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

/**
 * The line a set of declared parameters starts on: every default, in order. An object or list
 * default, or one holding a comma, is left out: the line could not carry it whole, and the run
 * takes the declared default on the server.
 */
export function formatParameterLine(definitions: readonly ScenarioParameterDefinition[]): string {
  return definitions
    .filter((definition) => definition.secret !== true)
    .filter(({ defaultValue }) => defaultValue === undefined || !isJsonParameterValue(defaultValue))
    .map((definition) => ({
      name: definition.name,
      text: displayTypedValue({ value: definition.defaultValue, type: definition.type }),
    }))
    .filter(({ text }) => !text.includes(","))
    .map(({ name, text }) => `${name}=${text}`)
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
  definitions: readonly ScenarioParameterDefinition[];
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

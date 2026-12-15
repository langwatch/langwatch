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
 * default is left out, and so is a default the line cannot hold as written (one with a comma, or
 * with spaces at either end): the line is text, and the run takes the declared default on the
 * server instead of a cut or trimmed one.
 */
export function formatParameterLine(definitions: readonly ScenarioParameterDefinition[]): string {
  return definitions
    .filter((definition) => definition.secret !== true)
    .filter(({ defaultValue }) => defaultValue === undefined || !isJsonParameterValue(defaultValue))
    .map((definition) => ({
      name: definition.name,
      text: displayTypedValue({ value: definition.defaultValue, type: definition.type }),
    }))
    .filter(({ name, text }) => readsBackAs({ name, text }))
    .map(({ name, text }) => `${name}=${text}`)
    .join(", ");
}

/** Whether `name=text` parses back to exactly that pair, so writing it on the line keeps the value. */
function readsBackAs({ name, text }: { name: string; text: string }): boolean {
  const pairs = parseParameterLine(`${name}=${text}`);
  return pairs.length === 1 && pairs[0]![0] === name && pairs[0]![1] === text;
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

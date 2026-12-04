/**
 * The parameter overrides of a run, as one line.
 * @see specs/features/agent-testing/run-dialog.feature
 */

import {
  displayOptionalValue,
  displayTypedValue,
  serializeOptionalTypedScalarValue,
  serializeScalarValue,
} from "@langwatch/design-system/json-value-text";
import {
  isFixtureValue,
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
 * The line a set of declared parameters starts on: every default, in order. A fixture default is
 * left out: the line is text, and the run takes the scenario's own fixture on the server.
 */
export function formatParameterLine(definitions: readonly ScenarioParameterDefinition[]): string {
  return definitions
    .filter((definition) => definition.secret !== true)
    .filter(({ defaultValue }) => defaultValue === undefined || !isFixtureValue(defaultValue))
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

/**
 * The declarations a line stands for, keeping every secret the case already declares.
 */
export function toParameterDefinitions({
  line,
  existing,
}: {
  line: string;
  /** What the case declares today, for the secrets and the descriptions. */
  existing: ScenarioParameterDefinition[];
}): ScenarioParameterDefinition[] {
  const secrets = existing.filter((definition) => definition.secret === true);
  const secretNames = new Set(secrets.map((definition) => definition.name));
  const known = new Map(existing.map((definition) => [definition.name, definition]));

  const declared = parseParameterLine(line)
    .filter(([name]) => !secretNames.has(name))
    .map(([name, raw]) => declarationOf({ name, raw, known: known.get(name) }));

  return [...declared, ...secrets];
}

/**
 * One declaration read off the line. The line carries the name and the
 * default alone; what else the case already said about the name, its
 * description, type and options, stays.
 */
function declarationOf({
  name,
  raw,
  known,
}: {
  name: string;
  raw: string;
  known: ScenarioParameterDefinition | undefined;
}): ScenarioParameterDefinition {
  const { description, type, options } = known ?? {};
  let defaultValue: string | number | boolean | undefined;
  if (raw === "") {
    defaultValue = undefined;
  } else if (type) {
    defaultValue = serializeOptionalTypedScalarValue({ raw, type });
  } else {
    defaultValue = serializeScalarValue(raw);
  }
  return {
    name,
    ...(description ? { description } : {}),
    ...(type ? { type } : {}),
    ...(options ? { options } : {}),
    ...(defaultValue === undefined ? {} : { defaultValue }),
  };
}

/**
 * A JSON Schema object as the SDK sends it, normalized into the parameter
 * definitions the run dialog and the scheduler read (ADR-128, "Parameters
 * declared by the agent").
 */

import {
  AgentParameterInvalidError,
  type ConnectedParameterDefinition,
  parameterNameSchema,
  TURN_FIELD_NAMES,
} from "@langwatch/agent-contract";
import {
  MAX_PARAMETER_DESCRIPTION_LENGTH,
  MAX_PARAMETER_OPTIONS,
  MAX_PARAMETER_VALUE_LENGTH,
  MAX_SCENARIO_PARAMETER_DEFINITIONS,
  scenarioParameterDefinitionsSchema,
  scenarioParameterValueSchema,
  type ScenarioParameterDefinition,
  type ScenarioParameterType,
  isJsonParameterValue,
  type JsonParameterValue,
  type ScalarParameterValue,
} from "@langwatch/scenario-contract";

export interface NormalizedParameters {
  parameters: ConnectedParameterDefinition[];
  /** What was changed on the way in, one line each, for the SDK to print. */
  notes: string[];
}

const SCALAR_TYPES: Record<string, ScenarioParameterType> = {
  string: "string",
  number: "number",
  integer: "number",
  boolean: "boolean",
};

/** A property's JSON Schema `type`, as one name, or nothing usable. */
function scalarTypeOf(property: Record<string, unknown>): {
  type: ScenarioParameterType;
  isDowngraded: boolean;
} {
  const declared = property.type;
  const declaredNames = typeof declared === "string" ? [declared] : [];
  const names = Array.isArray(declared)
    ? declared.filter((name): name is string => typeof name === "string")
    : declaredNames;
  // `Optional[int]` arrives as `["integer", "null"]`; null adds nothing.
  const concrete = names.filter((name) => name !== "null");
  if (concrete.length === 1) {
    const mapped = SCALAR_TYPES[concrete[0]!];
    if (mapped) {
      return { type: mapped, isDowngraded: false };
    }
  }

  // An enum with no type is a string list.
  if (concrete.length === 0 && Array.isArray(property.enum)) {
    return { type: "string", isDowngraded: false };
  }

  return { type: "string", isDowngraded: true };
}

/**
 * Whether a property takes a JSON object or list: an object or array type, or, with no type,
 * a `$ref` such as pydantic and zod emit for a model or an object or list default. It declares
 * an untyped parameter, which takes any JSON.
 */
function isJsonProperty(property: Record<string, unknown>): boolean {
  const declared = Array.isArray(property.type) ? property.type : [property.type];
  const concrete = declared.filter((name) => name !== "null");
  if (concrete.length === 1 && (concrete[0] === "object" || concrete[0] === "array")) return true;
  if (!concrete.every((name) => name === undefined)) return false;
  const hasJsonDefault = typeof property.default === "object" && property.default !== null;
  return typeof property.$ref === "string" || hasJsonDefault;
}

/**
 * The object or list default of a JSON property, or nothing. One the value limits refuse is
 * dropped with a note, so a deep default does not refuse the whole registration.
 */
function findJsonDefault({
  name,
  property,
  notes,
}: {
  name: string;
  property: Record<string, unknown>;
  notes: string[];
}): JsonParameterValue | undefined {
  const value = property.default;
  if (typeof value !== "object" || value === null) return undefined;
  const parsed = scenarioParameterValueSchema.safeParse(value);
  if (parsed.success && isJsonParameterValue(parsed.data)) return parsed.data;
  notes.push(`"${name}": the default was dropped, it is not a JSON value a run can carry`);
  return undefined;
}

/** Cuts at a code point, never between the two halves of a surrogate pair. */
function sliceAtCodePoint(value: string, max: number): string {
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** A string the text type accepts, cut to the cap, or nothing. */
function findCoercedString(value: unknown): string | undefined {
  if (typeof value === "string") {
    return sliceAtCodePoint(value, MAX_PARAMETER_VALUE_LENGTH);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return undefined;
}

/** A scalar the declared type accepts, or nothing. */
function findCoercedValue(
  value: unknown,
  type: ScenarioParameterType,
): ScalarParameterValue | undefined {
  switch (type) {
    case "string":
      return findCoercedString(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
  }
}

/** The closed list of one property, cut to the cap, with a note when cut. */
function findOptions({
  name,
  property,
  type,
  notes,
}: {
  name: string;
  property: Record<string, unknown>;
  type: ScenarioParameterType;
  notes: string[];
}): ScalarParameterValue[] | undefined {
  if (!Array.isArray(property.enum)) {
    return undefined;
  }

  const values = property.enum
    .map((value) => findCoercedValue(value, type))
    .filter((value): value is ScalarParameterValue => value !== undefined);
  if (values.length === 0) {
    return undefined;
  }

  if (values.length > MAX_PARAMETER_OPTIONS) {
    notes.push(
      `"${name}": the option list was cut to the first ${MAX_PARAMETER_OPTIONS} of ${values.length} values`,
    );

    return values.slice(0, MAX_PARAMETER_OPTIONS);
  }

  return values;
}

/** The name checked against the grammar, the reserved names and turn fields. */
function assertUsableName(name: string): void {
  if (TURN_FIELD_NAMES.has(name)) {
    throw new AgentParameterInvalidError({
      name,
      reason: "it is a turn field the platform sends on every call",
    });
  }

  if (!parameterNameSchema.validate(name)) {
    throw new AgentParameterInvalidError({
      name,
      reason:
        "names start with a letter or underscore and hold only letters, digits and underscores, up to 64 characters",
    });
  }
}

/** The property entries of an object schema, within the declaration cap. */
function propertyEntriesOf(schema: Record<string, unknown>): [string, unknown][] {
  const properties = schema.properties;
  if (
    properties !== undefined &&
    (typeof properties !== "object" || properties === null || Array.isArray(properties))
  ) {
    throw new AgentParameterInvalidError({
      name: null,
      reason: "the schema must be an object schema with named properties",
    });
  }

  const entries = Object.entries((properties ?? {}) as Record<string, unknown>);
  if (entries.length > MAX_SCENARIO_PARAMETER_DEFINITIONS) {
    throw new AgentParameterInvalidError({
      name: null,
      reason: `an agent can declare at most ${MAX_SCENARIO_PARAMETER_DEFINITIONS} parameters, ${entries.length} were sent`,
    });
  }

  return entries;
}

/** The names the schema marks required. */
function requiredNamesOf(schema: Record<string, unknown>): Set<string> {
  return new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((name): name is string => typeof name === "string")
      : [],
  );
}

/** The schema value of one property, or an empty object when it is not one. */
function propertyObjectOf(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** A secret belongs to the scenario, so the agent may not declare one. */
function assertNotSecret({
  name,
  property,
}: {
  name: string;
  property: Record<string, unknown>;
}): void {
  if (property.secret === true || property["x-langwatch-secret"] === true) {
    throw new AgentParameterInvalidError({
      name,
      reason: "a secret is declared on the scenario and supplied per run, never by the agent",
    });
  }
}

/** One property as a definition, with what the normalization changed noted. */
function normalizeProperty({
  name,
  raw,
  required,
  notes,
}: {
  name: string;
  raw: unknown;
  required: boolean;
  notes: string[];
}): ConnectedParameterDefinition {
  assertUsableName(name);
  const property = propertyObjectOf(raw);
  assertNotSecret({ name, property });
  const description =
    typeof property.description === "string"
      ? sliceAtCodePoint(property.description, MAX_PARAMETER_DESCRIPTION_LENGTH)
      : undefined;
  if (isJsonProperty(property)) {
    const jsonDefault = findJsonDefault({ name, property, notes });
    return {
      name,
      ...(description !== undefined && { description }),
      ...(jsonDefault !== undefined && { defaultValue: jsonDefault }),
      ...(required && jsonDefault === undefined && { required: true }),
    } as ConnectedParameterDefinition;
  }

  const { type, isDowngraded } = scalarTypeOf(property);
  if (isDowngraded) {
    notes.push(
      `"${name}": the type ${describeType(property.type)} is not supported and is presented as text`,
    );
  }

  const defaultValue = findCoercedValue(property.default, type);
  const options = findOptions({ name, property, type, notes });

  return {
    name,
    type,
    ...(description !== undefined && { description }),
    ...(defaultValue !== undefined && { defaultValue }),
    ...(options !== undefined && { options }),
    ...(required && defaultValue === undefined && { required: true }),
  } as ConnectedParameterDefinition;
}

/**
 * Our own sentence for a shape the scenario schema refused.
 */
function shapeFailureReason(rule: unknown): string {
  switch (rule) {
    case "duplicate-name":
      return "another parameter of this agent is declared with the same name";
    case "secret-default":
      return "a secret parameter cannot carry a default value";
    case "secret-options":
      return "a secret parameter cannot list options";
    default:
      return "the declaration does not match the shape a parameter takes";
  }
}

/**
 * The scenario schema is the one source of the shape, so what the SDK
 * declared is checked against it once more, exactly as a scenario is.
 */
function assertScenarioShape(parameters: ScenarioParameterDefinition[]): void {
  const parsed = scenarioParameterDefinitionsSchema.safeParse(parameters);
  if (parsed.success) {
    return;
  }

  const issue = parsed.error.issues[0];
  const rule = (issue as { params?: { rule?: unknown } } | undefined)?.params?.rule;

  throw new AgentParameterInvalidError({
    name: typeof issue?.path[0] === "number" ? (parameters[issue.path[0]]?.name ?? null) : null,
    reason: shapeFailureReason(rule),
  });
}

/**
 * Normalizes one JSON Schema object into parameter definitions.
 */
export function normalizeParameterSchema(schema: Record<string, unknown>): NormalizedParameters {
  const entries = propertyEntriesOf(schema);
  const required = requiredNamesOf(schema);
  const notes: string[] = [];
  const parameters = entries.map(([name, raw]) =>
    normalizeProperty({ name, raw, required: required.has(name), notes }),
  );
  assertScenarioShape(parameters);

  return { parameters, notes };
}

function describeType(declared: unknown): string {
  if (typeof declared === "string") {
    return `"${declared}"`;
  }

  if (Array.isArray(declared)) {
    return `"${declared.join(" | ")}"`;
  }

  return "of that property";
}

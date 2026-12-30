/**
 * Run parameters: three forms accepted (definition map, Standard JSON Schema,
 * or plain JSON Schema); no direct library instances.
 */

import type { AgentParameterValue, JsonSchemaObject } from "./protocol";

/** The scalar types a run parameter may hold. */
export type ParameterType = "string" | "number" | "boolean";

/** One entry of the definition map. */
export interface ParameterDefinition {
  /**
   * The value type. Read from `options`, then `default`, else string; an object default is
   * untyped.
   */
  type?: ParameterType;
  /** A closed list of accepted values. */
  options?: readonly string[];
  /** The value a run takes when it does not supply one. Without it the parameter is required. */
  default?: AgentParameterValue;
  description?: string;
}

/** Parameters declared by name. */
export type ParameterDefinitions = Record<string, ParameterDefinition>;

/**
 * The Standard JSON Schema converter an object exposes under `"~standard"`.
 * Method syntax on purpose: a method parameter is checked bivariantly, so
 * zod 4, valibot and arktype all fit without the SDK naming any of them.
 */
export interface StandardJsonSchemaConverter {
  input?(options: { readonly target: string }): Record<string, unknown>;
  output?(options: { readonly target: string }): Record<string, unknown>;
}

/** One problem a Standard Schema `validate` reports. */
export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

export type StandardSchemaResult<O> =
  | { readonly value: O; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] };

/**
 * Any object implementing the Standard JSON Schema interface. When it also
 * implements Standard Schema (`validate`), every call's values pass through
 * it first, so a zod 4 schema validates, fills defaults and types `params`.
 */
export interface StandardJsonSchema<O = unknown> {
  readonly "~standard": {
    readonly jsonSchema: StandardJsonSchemaConverter;
    validate?(value: unknown): StandardSchemaResult<O> | Promise<StandardSchemaResult<O>>;
    /** Type-only, from Standard Schema: the parsed output type. */
    readonly types?: { readonly input: unknown; readonly output: O } | undefined;
  };
}

/** The `output` field of a Standard Schema `types` entry, narrowed to a param record. */
type StandardOutputOf<T> =
  NonNullable<T> extends { readonly output: infer O }
    ? O extends Record<string, unknown>
      ? O
      : Record<string, AgentParameterValue>
    : Record<string, AgentParameterValue>;

/** The `params` type a Standard Schema object gives the handler: its parsed output. */
export type InferStandardOutput<S> = S extends {
  readonly "~standard": { readonly types?: infer T };
}
  ? [NonNullable<T>] extends [never]
    ? Record<string, AgentParameterValue>
    : StandardOutputOf<T>
  : Record<string, AgentParameterValue>;

/** Every form `parameters` accepts. */
export type ParameterInput = ParameterDefinitions | StandardJsonSchema | JsonSchemaObject;

/** One parameter as the platform lists it, derived from the schema. */
export interface ParameterSpec {
  name: string;
  /** Absent for an object, list or `$ref` property: it takes any JSON, passed on unchanged. */
  type?: ParameterType;
  options?: string[];
  default?: AgentParameterValue;
  description?: string;
  required?: boolean;
}

/** The refusal of a parameter definition or of a value a call supplied. */
export class AgentParameterError extends Error {
  readonly code = "agent_parameter_invalid";
  constructor(message: string) {
    super(message);
    this.name = "AgentParameterError";
  }
}

const ACCEPTED_FORMS =
  "parameters must be a definition map ({ model: { options: [...], default: '...' } }), a Standard JSON Schema object (one with \"~standard\".jsonSchema), or a JSON Schema object ({ type: 'object', properties })";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStandardJsonSchema = (value: unknown): value is StandardJsonSchema => {
  if (!isRecord(value)) return false;
  const standard = value["~standard"];
  return isRecord(standard) && isRecord(standard.jsonSchema);
};

const isJsonSchemaObject = (value: unknown): value is JsonSchemaObject =>
  isRecord(value) && value.type === "object" && isRecord(value.properties);

const isDefinitionMap = (value: unknown): value is ParameterDefinitions =>
  isRecord(value) && Object.values(value).every(isRecord);

const definitionType = (definition: ParameterDefinition): ParameterType | undefined => {
  if (definition.type) return definition.type;
  if (definition.options) return "string";
  const value = definition.default;
  if (typeof value === "object") return undefined;
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "string";
};

const definitionMapToSchema = (definitions: ParameterDefinitions): JsonSchemaObject => {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const [name, definition] of Object.entries(definitions)) {
    const type = definitionType(definition);
    // A JSON default declares its own shape, which the platform and this reader read as untyped.
    const shape = Array.isArray(definition.default) ? "array" : "object";
    const property: Record<string, unknown> = { type: type ?? shape };
    if (definition.options) property.enum = [...definition.options];
    if (definition.default !== undefined) property.default = definition.default;
    else required.push(name);
    if (definition.description !== undefined) property.description = definition.description;
    properties[name] = property;
  }
  const schema: JsonSchemaObject = { type: "object", properties };
  if (required.length > 0) schema.required = required;
  return schema;
};

const readStandardJsonSchema = (input: StandardJsonSchema): JsonSchemaObject => {
  const converter = input["~standard"].jsonSchema;
  const options = { target: "draft-2020-12" };
  const schema = converter.input?.(options) ?? converter.output?.(options);
  if (schema === undefined) {
    throw new AgentParameterError(
      `the "~standard".jsonSchema converter has no input function; ${ACCEPTED_FORMS}`,
    );
  }
  if (!isRecord(schema)) {
    throw new AgentParameterError(
      `the "~standard".jsonSchema converter returned no object; ${ACCEPTED_FORMS}`,
    );
  }
  return schema;
};

/**
 * The parameter schema the `register` frame carries, from any accepted form.
 * No parameters is an object schema with no properties.
 */
export function toParameterSchema(input: ParameterInput | undefined): JsonSchemaObject {
  if (input === undefined) return { type: "object", properties: {} };
  if (isStandardJsonSchema(input)) return readStandardJsonSchema(input);
  if (isJsonSchemaObject(input)) return input;
  if (isDefinitionMap(input)) return definitionMapToSchema(input);
  throw new AgentParameterError(ACCEPTED_FORMS);
}

const specType = (property: Record<string, unknown>): ParameterType | undefined => {
  const type = Array.isArray(property.type)
    ? property.type.find((item) => item !== "null")
    : property.type;
  if (type === "object" || type === "array") return undefined;
  if (type === undefined && typeof property.$ref === "string") return undefined;
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  return "string";
};

const scalar = (value: unknown): AgentParameterValue | undefined =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : undefined;

const jsonValue = (value: unknown): AgentParameterValue | undefined =>
  typeof value === "object" && value !== null ? (value as AgentParameterValue) : scalar(value);

/**
 * The parameters a schema declares, one spec per property, the way the
 * platform lists them. Object, list and `$ref` properties are untyped; other
 * unsupported types read as text.
 */
export function parameterSpecsFromSchema(schema: JsonSchemaObject): ParameterSpec[] {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(properties).map(([name, raw]) =>
    specFromProperty({ name, property: isRecord(raw) ? raw : {}, required: required.has(name) }),
  );
}

const stringOptions = (property: Record<string, unknown>): string[] | undefined => {
  if (!Array.isArray(property.enum)) return undefined;
  const options = property.enum.filter((item): item is string => typeof item === "string");
  return options.length > 0 ? options : undefined;
};

/** One property as a spec: an untyped one keeps a JSON default, a typed one a scalar. */
function specFromProperty({
  name,
  property,
  required,
}: {
  name: string;
  property: Record<string, unknown>;
  required: boolean;
}): ParameterSpec {
  const type = specType(property);
  const spec: ParameterSpec = type === undefined ? { name } : { name, type };
  const options = stringOptions(property);
  if (options) spec.options = options;
  const fallback = type === undefined ? jsonValue(property.default) : scalar(property.default);
  if (fallback !== undefined) spec.default = fallback;
  if (typeof property.description === "string") spec.description = property.description;
  spec.required = fallback === undefined && required;
  return spec;
}

const coerce = ({
  spec,
  value,
}: {
  spec: ParameterSpec;
  value: AgentParameterValue;
}): AgentParameterValue => {
  if (spec.type === undefined) return value;
  if (spec.type === "number") {
    return coerceNumber(spec.name, value);
  }
  if (spec.type === "boolean") {
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
    throw new AgentParameterError(
      `parameter "${spec.name}" must be true or false, got ${JSON.stringify(value)}`,
    );
  }
  const asString = asText(value);
  if (spec.options && !spec.options.includes(asString)) {
    throw new AgentParameterError(
      `parameter "${spec.name}" must be one of ${spec.options.join(", ")}, got ${JSON.stringify(value)}`,
    );
  }
  return asString;
};

/**
 * The values the handler receives: every declared parameter, from the call
 * or its default. A required parameter with no value, wrong type, or
 * outside the options is refused with `agent_parameter_invalid`.
 */
export function resolveParameterValues({
  specs,
  supplied,
}: {
  specs: ParameterSpec[];
  supplied: Record<string, AgentParameterValue> | undefined;
}): Record<string, AgentParameterValue> {
  const values: Record<string, AgentParameterValue> = { ...supplied };
  for (const spec of specs) {
    const value = values[spec.name];
    if (value === undefined) {
      if (spec.default !== undefined) {
        // A copy, so a handler that mutates an object default cannot change the next call's.
        values[spec.name] = structuredClone(spec.default);
        continue;
      }
      if (!spec.required) continue;
      throw new AgentParameterError(
        `parameter "${spec.name}" is required and the run did not supply it`,
      );
    }
    values[spec.name] = coerce({ spec, value });
  }
  return values;
}

const issuePath = (issue: StandardSchemaIssue): string =>
  (issue.path ?? [])
    .map((segment) =>
      typeof segment === "object" && segment !== null ? String(segment.key) : String(segment),
    )
    .join(".");

/**
 * The values after the schema's own `validate`: a zod 4 schema refines,
 * fills defaults and strips what it doesn't declare. A refusal names every
 * issue's path; undeclared names pass through untouched.
 */
export async function validateParameterValues({
  schema,
  values,
}: {
  schema: StandardJsonSchema;
  values: Record<string, AgentParameterValue>;
}): Promise<Record<string, AgentParameterValue>> {
  const standard = schema["~standard"];
  const result = await standard.validate?.(values);
  if (result === undefined) return values;
  if (result.issues) {
    const detail = result.issues
      .map((issue) => {
        const path = issuePath(issue);
        return path ? `${path}: ${issue.message}` : issue.message;
      })
      .join("; ");
    throw new AgentParameterError(`parameters refused by the schema: ${detail}`);
  }
  const parsed = isRecord(result.value)
    ? (result.value as Record<string, AgentParameterValue>)
    : {};
  return { ...values, ...parsed };
}

/** What every call's parameters go through before the handler runs. */
export type ParameterReader = (
  supplied: Record<string, AgentParameterValue> | undefined,
) => Promise<Record<string, AgentParameterValue>>;

/**
 * The reader of one agent: defaults and coercion from the specs, then the
 * schema's own validation when the input carries one.
 */
export function createParameterReader({
  input,
  specs,
}: {
  input: ParameterInput | undefined;
  specs: ParameterSpec[];
}): ParameterReader {
  const schema = isStandardJsonSchema(input) ? input : undefined;
  return async (supplied) => {
    const values = resolveParameterValues({ specs, supplied });
    return schema ? validateParameterValues({ schema, values }) : values;
  };
}

function asText(value: AgentParameterValue): string {
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function coerceNumber(name: string, value: AgentParameterValue): number {
  if (typeof value === "object") {
    throw new AgentParameterError(
      `parameter "${name}" must be a number, got ${JSON.stringify(value)}`,
    );
  }
  const asNumber = typeof value === "number" ? value : Number(value);
  if (typeof value === "boolean") {
    throw new AgentParameterError(
      `parameter "${name}" must be a number, got ${JSON.stringify(value)}`,
    );
  }
  if (!Number.isFinite(asNumber)) {
    throw new AgentParameterError(
      `parameter "${name}" must be a number, got ${JSON.stringify(value)}`,
    );
  }
  const stringValue = String(value).trim();
  if (stringValue === "") {
    throw new AgentParameterError(
      `parameter "${name}" must be a number, got ${JSON.stringify(value)}`,
    );
  }
  return asNumber;
}

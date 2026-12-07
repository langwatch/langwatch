import type { Named } from "@langwatch/module";
import { z } from "zod";

export const MAX_SCENARIO_PARAMETER_DEFINITIONS = 20;
export const MAX_RUN_PARAMETER_KEYS = 50;
/**
 * All of a run's values together, serialized. 64 KiB, the same cap as a connector block's state,
 * so a run's fixtures fit what its setup may return for them.
 */
export const MAX_RUN_PARAMETER_BYTES = 65_536;
export const MAX_PARAMETER_VALUE_LENGTH = 4096;
export const MAX_PARAMETER_NAME_LENGTH = 64;
export const MAX_PARAMETER_DESCRIPTION_LENGTH = 500;

/** How many values a closed option list may hold. */
export const MAX_PARAMETER_OPTIONS = 50;

/** The value types a declaration can name. */
export const SCENARIO_PARAMETER_TYPES = ["string", "number", "boolean"] as const;
export type ScenarioParameterType = (typeof SCENARIO_PARAMETER_TYPES)[number];

export const SCENARIO_PARAMETER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const reservedParameterNames = new Set(["__proto__", "constructor", "prototype"]);

function isUsableParameterName(name: string): boolean {
  return SCENARIO_PARAMETER_NAME_PATTERN.test(name) && !reservedParameterNames.has(name);
}
const parameterNameMessage =
  "Parameter names start with a letter or underscore and may contain only letters, digits and underscores";
const reservedNameMessage = `Parameter names cannot be ${[...reservedParameterNames].join(", ")}`;

const scalarParameterValueSchema = z.union([
  z.string().max(MAX_PARAMETER_VALUE_LENGTH),
  z.number(),
  z.boolean(),
]);
/** A string, number or boolean: what an option list holds. */
export type ScalarParameterValue = z.infer<typeof scalarParameterValueSchema>;

// Fixture parameters (decision 2026-12-02, scenario params as fixtures): a parameter named for an
// entity type holds one entity object or a list of them, and links to another entity with an
// explicit `{"$ref": "customers[0].id"}`. LangWatch only checks the links; the connector's setup
// resolves them, because only it learns the real ids.

const REFERENCE_KEY = "$ref";
/** `entity.field` for a single-object fixture, `entity[index].field` for a list. */
const REFERENCE_PATH =
  /^([A-Za-z_][A-Za-z0-9_]*)(?:\[(0|[1-9][0-9]*)\])?\.([A-Za-z_][A-Za-z0-9_]*)$/;
const malformedReferenceMessage =
  'A $ref is an object with only the key "$ref", whose value is a path such as "customers[0].id" or "project.id"';

/** A `{"$ref": path}` link from one fixture entity to a field of another. */
export type FixtureReference = {
  path: string;
  /** The parameter that holds the target entity. */
  entity: string;
  /** The target's place in a list fixture; absent for a single-object fixture. */
  index: number | undefined;
  field: string;
};

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What an object reads as: not a reference, a well-formed one, or a malformed one. */
function readReference(
  value: Record<string, unknown>,
): { kind: "none" } | { kind: "malformed" } | { kind: "reference"; reference: FixtureReference } {
  if (!Object.hasOwn(value, REFERENCE_KEY)) return { kind: "none" };
  const path = value[REFERENCE_KEY];
  if (Object.keys(value).length !== 1 || typeof path !== "string") return { kind: "malformed" };
  const match = REFERENCE_PATH.exec(path);
  if (!match) return { kind: "malformed" };
  const [, entity = "", index, field = ""] = match;
  return {
    kind: "reference",
    reference: { path, entity, index: index === undefined ? undefined : Number(index), field },
  };
}

/** Every reference inside a value, depth first, and whether any object was malformed. */
function walkReferences(value: unknown): { references: FixtureReference[]; faults: string[] } {
  const references: FixtureReference[] = [];
  const faults: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isJsonObject(node)) return;
    const read = readReference(node);
    if (read.kind === "malformed") {
      faults.push(malformedReferenceMessage);
      return;
    }
    if (read.kind === "reference") {
      references.push(read.reference);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (reservedParameterNames.has(key)) faults.push(`A fixture field cannot be named ${key}`);
      visit(child);
    }
  };
  visit(value);
  return { references, faults };
}

/** A JSON value inside a fixture entity. */
export type FixtureField =
  | string
  | number
  | boolean
  | null
  | FixtureList
  | { [key: string]: FixtureField };
/**
 * A JSON list inside a fixture. An interface, not `FixtureField[]`: TypeScript maps an array
 * type's element eagerly, so react-hook-form's deep types recursed on one without end (TS2589).
 */
export interface FixtureList extends Array<FixtureField> {}
const fixtureFieldSchema: z.ZodType<FixtureField> = z.json();

const fixtureEntitySchema = z
  .record(z.string(), fixtureFieldSchema)
  .superRefine((entity, context) => {
    if (readReference(entity).kind !== "none") {
      context.addIssue({
        code: "custom",
        message: "A fixture entity is an object of fields, not a $ref",
      });
      return;
    }
    for (const message of new Set(walkReferences(entity).faults)) {
      context.addIssue({ code: "custom", message });
    }
  });

/** One entity object, or a list of them: what a fixture parameter holds. */
const fixtureValueSchema = z.union([fixtureEntitySchema, z.array(fixtureEntitySchema)]);
export type FixtureValue = z.infer<typeof fixtureValueSchema>;

/** How deep objects and lists may nest in one parameter value, the value itself counted as one. */
export const MAX_FIXTURE_DEPTH = 32;
const fixtureDepthMessage = `A fixture nests at most ${MAX_FIXTURE_DEPTH} levels of objects and lists`;

/** Whether a value nests past the limit, measured over a stack so no depth can overflow it. */
function nestsTooDeep(value: unknown): boolean {
  const pending: { node: unknown; depth: number }[] = [{ node: value, depth: 1 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, depth } = next;
    if (typeof node !== "object" || node === null) continue;
    if (depth > MAX_FIXTURE_DEPTH) return true;
    for (const child of Object.values(node)) pending.push({ node: child, depth: depth + 1 });
  }
  return false;
}

const parameterValueUnionSchema = z.union([scalarParameterValueSchema, fixtureValueSchema]);
// The depth check refuses first, so z.json() and the $ref walk never recurse past the limit.
const parameterValueSchema = z.preprocess<
  unknown,
  typeof parameterValueUnionSchema,
  z.input<typeof parameterValueUnionSchema>
>((value, context) => {
  if (nestsTooDeep(value)) context.addIssue({ code: "custom", message: fixtureDepthMessage });
  return value;
}, parameterValueUnionSchema);
export interface ScenarioParameterValueSchema extends Named<typeof parameterValueSchema> {}
/** One run parameter value, for a peer that carries run values under its own record. */
export const scenarioParameterValueSchema: ScenarioParameterValueSchema = parameterValueSchema;
/** A scalar, or a fixture: one entity object or a list of them. */
export type ScenarioParameterValue = z.infer<typeof parameterValueSchema>;

/** Whether a value is a fixture rather than a scalar. */
export function isFixtureValue(value: ScenarioParameterValue): value is FixtureValue {
  return typeof value === "object";
}

/** A value as one line of text: a scalar as itself, a fixture as its JSON. */
export function parameterValueText(value: ScenarioParameterValue): string {
  return isFixtureValue(value) ? JSON.stringify(value) : String(value);
}

/** Where a fixture entity sits once the earlier parameters are read. */
type SeenFixture = { list: true; length: number } | { list: false };

function pointsAtEarlierEntity({
  reference,
  seen,
  name,
  index,
}: {
  reference: FixtureReference;
  seen: ReadonlyMap<string, SeenFixture>;
  /** The parameter holding the reference. */
  name: string;
  /** The holder's place in its list; absent for a single-object fixture. */
  index: number | undefined;
}): boolean {
  if (reference.entity === name) {
    return index !== undefined && reference.index !== undefined && reference.index < index;
  }
  const target = seen.get(reference.entity);
  if (target === undefined) return false;
  if (!target.list) return reference.index === undefined;
  return reference.index !== undefined && reference.index < target.length;
}

/**
 * The first `$ref` that does not point at an entity before it: a fixture parameter earlier in
 * the values, or an earlier item of the same list. The values' order is the dependency order the
 * connector's setup creates entities in, so a link forward could never be resolved.
 */
export function findUnresolvableFixtureReference(
  values: RunParameterValues,
): { name: string; ref: string } | undefined {
  const seen = new Map<string, SeenFixture>();
  for (const [name, value] of Object.entries(values)) {
    if (!isFixtureValue(value)) continue;
    const [ref] = findUnresolvableReferences({ name, value, seen });
    if (ref !== undefined) return { name, ref };
    seen.set(name, describeFixture(value));
  }
  return undefined;
}

function describeFixture(value: FixtureValue): SeenFixture {
  return Array.isArray(value) ? { list: true, length: value.length } : { list: false };
}

/** The paths of the references in one fixture parameter that point at no earlier entity. */
function findUnresolvableReferences({
  name,
  value,
  seen,
}: {
  name: string;
  value: FixtureValue;
  seen: ReadonlyMap<string, SeenFixture>;
}): string[] {
  const entities: unknown[] = Array.isArray(value) ? value : [value];
  return entities.flatMap((entity, position) => {
    const index = Array.isArray(value) ? position : undefined;
    return walkReferences(entity)
      .references.filter((reference) => !pointsAtEarlierEntity({ reference, seen, name, index }))
      .map((reference) => reference.path);
  });
}

/** What a secret parameter with a default value is refused with. */
export const SECRET_PARAMETER_DEFAULT_MESSAGE = "A secret parameter cannot carry a default value";

/** What a secret parameter with an option list is refused with. */
export const SECRET_PARAMETER_OPTIONS_MESSAGE = "A secret parameter cannot list options";

const scenarioParameterDefinitionSchemaDefinition = z
  .object({
    name: z
      .string()
      .min(1)
      .max(MAX_PARAMETER_NAME_LENGTH)
      .regex(SCENARIO_PARAMETER_NAME_PATTERN, parameterNameMessage)
      .refine((name) => !reservedParameterNames.has(name), {
        message: reservedNameMessage,
      }),
    description: z.string().max(MAX_PARAMETER_DESCRIPTION_LENGTH).optional(),
    defaultValue: parameterValueSchema.optional(),
    secret: z.boolean().optional(),
    /**
     * The value type. Absent on a declaration authored before types existed,
     * which reads as text. A connected agent declares it from the function's
     * own annotations.
     */
    type: z.enum(SCENARIO_PARAMETER_TYPES).optional(),
    /**
     * A closed list of the values the parameter accepts. A run that supplies a
     * value outside the list is refused before anything is scheduled.
     */
    options: z
      .array(scalarParameterValueSchema)
      .max(MAX_PARAMETER_OPTIONS, `A parameter can list at most ${MAX_PARAMETER_OPTIONS} options`)
      .optional(),
    /**
     * Whether a run must supply a value. Declared by a connected agent whose
     * function has no default for the parameter; the SDK refuses a call that
     * carries none before the function runs.
     */
    required: z.boolean().optional(),
  })
  .strict();
export interface ScenarioParameterDefinitionSchema extends Named<
  typeof scenarioParameterDefinitionSchemaDefinition
> {}
export const scenarioParameterDefinitionSchema: ScenarioParameterDefinitionSchema =
  scenarioParameterDefinitionSchemaDefinition;
export type ScenarioParameterDefinition = z.infer<typeof scenarioParameterDefinitionSchema>;

const scenarioParameterDefinitionsSchemaDefinition = z
  .array(scenarioParameterDefinitionSchema)
  .max(
    MAX_SCENARIO_PARAMETER_DEFINITIONS,
    `A scenario can declare at most ${MAX_SCENARIO_PARAMETER_DEFINITIONS} parameters`,
  )
  .superRefine((definitions, context) => {
    const names = new Set<string>();
    for (const [index, definition] of definitions.entries()) {
      if (definition.secret === true && definition.defaultValue !== undefined) {
        context.addIssue({
          code: "custom",
          path: [index, "defaultValue"],
          message: SECRET_PARAMETER_DEFAULT_MESSAGE,
        });
      }
      // An option list on a secret parameter is the same fault as a default:
      // the credentials would sit in clear on the scenario row.
      if (definition.secret === true && definition.options !== undefined) {
        context.addIssue({
          code: "custom",
          path: [index, "options"],
          message: SECRET_PARAMETER_OPTIONS_MESSAGE,
        });
      }
      if (names.has(definition.name)) {
        context.addIssue({
          code: "custom",
          path: [index, "name"],
          message: `Duplicate parameter name "${definition.name}"`,
        });
      }
      names.add(definition.name);
    }
  });
export interface ScenarioParameterDefinitionsSchema extends Named<
  typeof scenarioParameterDefinitionsSchemaDefinition
> {}
export const scenarioParameterDefinitionsSchema: ScenarioParameterDefinitionsSchema =
  scenarioParameterDefinitionsSchemaDefinition;

/** The UTF-8 size of a run's values as they are sent on: what `MAX_RUN_PARAMETER_BYTES` caps. */
export function runParameterBytes(values: Readonly<Record<string, unknown>>): number {
  return new TextEncoder().encode(JSON.stringify(values)).length;
}

const runParameterKeySchema = z.string().refine((name) => !reservedParameterNames.has(name), {
  message: reservedNameMessage,
});

const runParameterValuesObjectSchema = z
  .record(runParameterKeySchema, parameterValueSchema)
  .superRefine((values, context) => {
    const names = Object.keys(values);
    for (const name of names) {
      if (!SCENARIO_PARAMETER_NAME_PATTERN.test(name)) {
        context.addIssue({
          code: "custom",
          path: [name],
          message: parameterNameMessage,
        });
      }
    }
    if (names.length > MAX_RUN_PARAMETER_KEYS) {
      context.addIssue({
        code: "custom",
        message: `A run can supply at most ${MAX_RUN_PARAMETER_KEYS} parameter values`,
      });
    }
    if (runParameterBytes(values) > MAX_RUN_PARAMETER_BYTES) {
      context.addIssue({
        code: "custom",
        message: `Parameter values are limited to ${MAX_RUN_PARAMETER_BYTES} bytes in total`,
      });
    }
  });

export const runParameterValuesSchema = z.preprocess<
  unknown,
  typeof runParameterValuesObjectSchema,
  z.input<typeof runParameterValuesObjectSchema>
>((value) => {
  if (value === null) return value;
  if (typeof value !== "object") return value;
  const names = Object.keys(value);
  const hasReservedName = names.some((name) => reservedParameterNames.has(name));
  if (hasReservedName) {
    return undefined;
  }
  return value;
}, runParameterValuesObjectSchema);
export type RunParameterValues = z.infer<typeof runParameterValuesSchema>;

/**
 * Reads parameter values back off the raw JSON a run stored them as.
 * Tolerant on purpose: an unrecognised value is dropped rather than failing
 * the whole read. A run that stored none, or predates the field, reads empty.
 */
export function parseRunParametersJson(raw: string): RunParameterValues {
  if (raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }

  const values: RunParameterValues = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      values[name] = value;
      continue;
    }
    const parsedValue = parameterValueSchema.safeParse(value);
    if (parsedValue.success) values[name] = parsedValue.data;
  }
  return values;
}

export function parseScenarioParameterDefinitions(value: unknown): ScenarioParameterDefinition[] {
  if (value === null || value === undefined) return [];
  const parsed = scenarioParameterDefinitionsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** Splits parameters that render into scenario text from run-only secrets. */
export function partitionParameterDefinitions(
  definitions: readonly ScenarioParameterDefinition[],
): {
  plain: ScenarioParameterDefinition[];
  secret: ScenarioParameterDefinition[];
} {
  const plain: ScenarioParameterDefinition[] = [];
  const secret: ScenarioParameterDefinition[] = [];
  for (const definition of definitions) {
    if (definition.secret === true) secret.push(definition);
    else plain.push(definition);
  }
  return { plain, secret };
}

/** Returns a value record without the supplied names. */
export function withoutParameterNames({
  values,
  names,
}: {
  values?: RunParameterValues;
  names: ReadonlySet<string>;
}): RunParameterValues {
  if (!values) return {};
  if (names.size === 0) return values;
  return Object.fromEntries(Object.entries(values).filter(([name]) => !names.has(name)));
}

/**
 * Resolves declared defaults, overridden by caller-provided values, in declaration order: the
 * first declaration of a name places it, so fixtures reach setup in the order they depend on.
 */
export function mergeRunParameters({
  definitions,
  values,
}: {
  definitions: readonly ScenarioParameterDefinition[];
  values?: RunParameterValues;
}): RunParameterValues {
  const resolved = new Map<string, ScenarioParameterValue>();
  for (const definition of definitions) {
    if (definition.defaultValue !== undefined && isUsableParameterName(definition.name)) {
      resolved.set(definition.name, definition.defaultValue);
    }
  }
  for (const [name, value] of Object.entries(values ?? {})) {
    if (isUsableParameterName(name)) resolved.set(name, value);
  }
  const declaredAt = new Map<string, number>();
  for (const [position, { name }] of definitions.entries()) {
    if (!declaredAt.has(name)) declaredAt.set(name, position);
  }
  const placeOf = (name: string) => declaredAt.get(name) ?? Number.POSITIVE_INFINITY;
  return Object.fromEntries(
    [...resolved].toSorted(([left], [right]) => placeOf(left) - placeOf(right)),
  );
}

/** Lists supplied names that no scenario in a run declares. */
export function findUnknownParameterKeys({
  declaredNames,
  values,
}: {
  declaredNames: Iterable<string>;
  values: RunParameterValues;
}): string[] {
  const declared = new Set(declaredNames);
  return Object.keys(values).filter((name) => !declared.has(name));
}

// Inline run parameters: `{ key: value }` in a situation (ADR-180).

/** Single braces only: `{{ ... }}` around a declaration stays Liquid's to read. */
const INLINE_DECLARATION = /(?<!\{)\{[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*:([^{}\n]*)\}(?!\})/g;

/** What the situation declares inline, and the text Liquid renders in its place. */
export type InlineRunParameters = {
  /** The situation with each declaration replaced by a `params` reference. */
  template: string;
  /** One definition per name, carrying the first default written for it. */
  definitions: ScenarioParameterDefinition[];
};

/** One declaration the reader accepted, and where it sits in the text. */
type InlineDeclarationMatch = {
  definition: ScenarioParameterDefinition;
  defaultValue: string;
  start: number;
  end: number;
};

/** The one reader of inline declarations: the run path and the editor both go through it. */
function readInlineDeclarations(text: string): {
  template: string;
  matches: InlineDeclarationMatch[];
} {
  const matches: InlineDeclarationMatch[] = [];
  let template = "";
  let at = 0;
  for (const match of text.matchAll(INLINE_DECLARATION)) {
    const [declaration, name = "", raw = ""] = match;
    const defaultValue = raw.trim();
    const parsed = scenarioParameterDefinitionSchema.safeParse({ name, defaultValue });
    if (!parsed.success || defaultValue === "") continue;
    const start = match.index;
    const end = start + declaration.length;
    matches.push({ definition: parsed.data, defaultValue, start, end });
    template += `${text.slice(at, start)}{{ params.${name} }}`;
    at = end;
  }
  template += text.slice(at);
  return { template, matches };
}

/**
 * Reads every `{ key: value }` declaration out of a situation. Each one
 * becomes `{{ params.key }}`, so the run's resolved value shows where the
 * declaration was. Anything that is not a valid declaration stays as text.
 */
export function extractInlineRunParameters({ text }: { text: string }): InlineRunParameters {
  const { template, matches } = readInlineDeclarations(text);
  return { template, definitions: firstPerName(matches.map(({ definition }) => definition)) };
}

function firstPerName(
  definitions: readonly ScenarioParameterDefinition[],
): ScenarioParameterDefinition[] {
  const byName = new Map<string, ScenarioParameterDefinition>();
  for (const definition of definitions) {
    if (!byName.has(definition.name)) byName.set(definition.name, definition);
  }
  return [...byName.values()];
}

/** The inline names a run declares: those no stored one has, as many as fit beside the stored. */
function inlineWithinLimit({
  inline,
  stored,
}: {
  inline: readonly ScenarioParameterDefinition[];
  stored: readonly ScenarioParameterDefinition[];
}): ScenarioParameterDefinition[] {
  const storedNames = new Set(stored.map((definition) => definition.name));
  const room = Math.max(0, MAX_SCENARIO_PARAMETER_DEFINITIONS - stored.length);
  return inline.filter((definition) => !storedNames.has(definition.name)).slice(0, room);
}

/** How a run reads one inline declaration, given what else the scenario declares. */
export type InlineDeclarationStatus =
  | { kind: "declared" }
  /** The name was declared earlier with another default, which is the one used. */
  | { kind: "duplicate"; usedDefault: string }
  /** A stored parameter has the name; its declaration wins. */
  | { kind: "stored"; storedDefault: ScenarioParameterValue | undefined }
  /** A stored secret has the name; the run refuses it (`scenario_secret_parameter_in_text`). */
  | { kind: "secret" }
  /** Past `MAX_SCENARIO_PARAMETER_DEFINITIONS`, stored counted first; the run ignores it. */
  | { kind: "over_limit" };

/** One inline declaration in a situation: its place in the text and how a run reads it. */
export type InlineDeclaration = {
  name: string;
  defaultValue: string;
  start: number;
  end: number;
  status: InlineDeclarationStatus;
};

/**
 * Every inline declaration in a situation, in order, each with its conflict
 * against the stored parameters, the parameter limit or an earlier declaration.
 * Same reader as `extractInlineRunParameters`: what an editor marks, a run declares.
 */
export function inlineDeclarationsOf({
  text,
  parameters,
}: {
  text: string;
  /** The scenario's stored parameters, secrets included. */
  parameters: readonly ScenarioParameterDefinition[];
}): InlineDeclaration[] {
  const stored = new Map(parameters.map((definition) => [definition.name, definition]));
  const { matches } = readInlineDeclarations(text);
  const withinLimit = new Set(
    inlineWithinLimit({
      inline: firstPerName(matches.map(({ definition }) => definition)),
      stored: parameters,
    }).map(({ name }) => name),
  );
  const firstDefaults = new Map<string, string>();
  return matches.map(({ definition, defaultValue, start, end }) => {
    const { name } = definition;
    const first = firstDefaults.get(name);
    if (first === undefined) firstDefaults.set(name, defaultValue);
    return {
      name,
      defaultValue,
      start,
      end,
      status: inlineStatus({
        stored: stored.get(name),
        overLimit: !withinLimit.has(name),
        first,
        defaultValue,
      }),
    };
  });
}

/** Secret outranks stored, stored outranks over the limit, which outranks a duplicate. */
function inlineStatus({
  stored,
  overLimit,
  first,
  defaultValue,
}: {
  stored: ScenarioParameterDefinition | undefined;
  overLimit: boolean;
  first: string | undefined;
  defaultValue: string;
}): InlineDeclarationStatus {
  if (stored?.secret === true) return { kind: "secret" };
  if (stored) return { kind: "stored", storedDefault: stored.defaultValue };
  if (overLimit) return { kind: "over_limit" };
  if (first !== undefined && first !== defaultValue) {
    return { kind: "duplicate", usedDefault: first };
  }
  return { kind: "declared" };
}

/**
 * Stored and inline declarations, and the situation to render. A stored one
 * wins over an inline one of the same name, so no secret gains a default from
 * the text; inline names past the stored limit stay undeclared (refused as missing).
 */
export function declaredScenarioParameters({
  parameters,
  situation,
}: {
  parameters: unknown;
  situation: string;
}): { definitions: ScenarioParameterDefinition[]; situation: string } {
  const stored = parseScenarioParameterDefinitions(parameters);
  const inline = extractInlineRunParameters({ text: situation });
  return {
    definitions: [...stored, ...inlineWithinLimit({ inline: inline.definitions, stored })],
    situation: inline.template,
  };
}

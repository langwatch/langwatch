/**
 * The scenario editor's parameters as rows: a scalar per name, or a fixture per entity type
 * (decision 2026-12-02, scenario params as fixtures). Every function here is pure.
 * @see specs/features/agent-testing/cases-table.feature
 */

import {
  type ConnectorFixtureType,
  type FixtureJsonSchema,
  type FixtureJsonValue,
  fillFixture,
} from "@langwatch/agent-contract";
import {
  displayTypedValue,
  displayValue,
  serializeOptionalScalarValue,
  serializeOptionalTypedScalarValue,
  serializeScalarValue,
} from "@langwatch/design-system/json-value-text";
import {
  findUnresolvableFixtureReference,
  isFixtureValue,
  type RunParameterValues,
  runParameterValuesSchema,
  type ScenarioParameterDefinition,
  type ScenarioParameterValue,
} from "@langwatch/scenario-contract";

/** A scalar parameter as typed: its name and its default as text. */
export type ScalarParameterRow = { kind: "scalar"; name: string; raw: string };
/** A fixture parameter: the entity type it fills, and its entity or entities as JSON text. */
export type FixtureParameterRow = { kind: "fixture"; name: string; json: string };
export type ScenarioParameterRow = ScalarParameterRow | FixtureParameterRow;
/** The non-secret parameters, in the order setup creates the fixtures in. */
export type ScenarioParameterDraft = ScenarioParameterRow[];

/** One thing a save would refuse about the parameters. */
export type ParameterDraftProblem = {
  /** The row it belongs to; absent for one about the parameters as a whole. */
  row?: number;
  /** Where inside a fixture, read like a `$ref`: `users[0].role`. */
  path?: string;
  message: string;
};

/** A fixture type one of the project's connectors declares, and which connector. */
export type DeclaredFixtureType = { agentName: string; type: ConnectorFixtureType };

/** Where a fixture entity's field comes from when setup creates it. */
export type FixtureFieldSource = "scenario" | "default" | "setup" | "missing";

/** One field of one entity, and what clicking it adds when the scenario leaves it unset. */
export type FixtureFieldStatus = {
  field: string;
  source: FixtureFieldSource;
  /** The default, or an empty value of the field's type; absent when the scenario sets it. */
  value?: FixtureJsonValue;
};

const NOT_A_FIXTURE = "A fixture is one object or a list of objects";

/** What a stored scenario's parameters read as in the editor; secrets stay on the scenario. */
export function draftFromDefinitions(
  definitions: readonly ScenarioParameterDefinition[],
): ScenarioParameterDraft {
  return definitions
    .filter((definition) => definition.secret !== true)
    .map(({ name, defaultValue, type }): ScenarioParameterRow => {
      if (defaultValue !== undefined && isFixtureValue(defaultValue)) {
        return { kind: "fixture", name, json: fixtureJson(defaultValue) };
      }
      return { kind: "scalar", name, raw: displayTypedValue({ value: defaultValue, type }) };
    });
}

/**
 * The declarations a draft stands for, keeping every secret the case already declares and what
 * else it said about each name: description, type and options.
 */
export function definitionsFromDraft({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  /** What the case declares today, for the secrets and the descriptions. */
  existing: readonly ScenarioParameterDefinition[];
}): ScenarioParameterDefinition[] {
  const secrets = existing.filter((definition) => definition.secret === true);
  const secretNames = new Set(secrets.map((definition) => definition.name));
  const known = new Map(existing.map((definition) => [definition.name, definition]));
  const declared = namedRows(draft)
    .filter(({ row }) => !secretNames.has(row.name.trim()))
    .map(({ row }) => declarationOf({ row, known: known.get(row.name.trim()) }));
  return [...declared, ...secrets];
}

/**
 * The whole draft as one JSON object, a parameter with no default as `null`; nothing while a
 * fixture's JSON does not parse.
 */
export function jsonFromDraft({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  existing: readonly ScenarioParameterDefinition[];
}): string | undefined {
  const unreadable = namedRows(draft).some(
    ({ row }) => row.kind === "fixture" && !parseFixtureJson(row.json).ok,
  );
  if (unreadable) return undefined;
  const object: Record<string, ScenarioParameterValue | null> = {};
  for (const definition of definitionsFromDraft({ draft, existing })) {
    if (definition.secret === true) continue;
    object[definition.name] = definition.defaultValue ?? null;
  }
  return JSON.stringify(object, null, 2);
}

/** The rows one JSON object stands for, or why it stands for none. */
export function draftFromJson(
  text: string,
): { ok: true; draft: ScenarioParameterDraft } | { ok: false; message: string } {
  const parsed = parseFixtureJson(text);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  if (!isJsonObject(parsed.value)) {
    return { ok: false, message: "The parameters are one JSON object of names and values" };
  }
  const draft: ScenarioParameterDraft = [];
  for (const [name, value] of Object.entries(parsed.value)) {
    if (value === null) {
      draft.push({ kind: "scalar", name, raw: "" });
    } else if (typeof value === "object") {
      draft.push({ kind: "fixture", name, json: fixtureJson(value) });
    } else {
      draft.push({ kind: "scalar", name, raw: displayValue(value) });
    }
  }
  return { ok: true, draft };
}

/**
 * What a save would refuse, per row and path: JSON that does not parse, the run limits (depth,
 * keys, size), a `$ref` to no earlier entity, and a fixture no declared type of its name accepts.
 */
export function draftProblems({
  draft,
  fixtureTypes,
}: {
  draft: ScenarioParameterDraft;
  /** Every fixture type the project's connectors declare; one name may come more than once. */
  fixtureTypes: readonly ConnectorFixtureType[];
}): ParameterDraftProblem[] {
  const { values, rows, problems } = readDraft(draft);
  if (problems.length > 0) return problems;

  const parsed = runParameterValuesSchema.safeParse(values);
  if (!parsed.success) return parsed.error.issues.map((issue) => issueProblem({ issue, rows }));

  return [
    ...referenceProblems({ values, rows }),
    ...fixtureTypeProblems({ values, rows, fixtureTypes }),
  ];
}

/** A run-limit issue on its row, its path read like a `$ref`. */
function issueProblem({
  issue,
  rows,
}: {
  issue: { path: readonly PropertyKey[]; message: string };
  rows: ReadonlyMap<string, number>;
}): ParameterDraftProblem {
  const [name, ...rest] = issue.path;
  if (typeof name !== "string") return { message: issue.message };
  return {
    ...rowField(rows.get(name)),
    ...(rest.length > 0 ? { path: pathText(name, rest) } : {}),
    message: issue.message,
  };
}

/** The first `$ref` that points at no earlier entity, on its row. */
function referenceProblems({
  values,
  rows,
}: {
  values: RunParameterValues;
  rows: ReadonlyMap<string, number>;
}): ParameterDraftProblem[] {
  const unresolvable = findUnresolvableFixtureReference(values);
  if (!unresolvable) return [];
  return [
    {
      ...rowField(rows.get(unresolvable.name)),
      message:
        `The $ref ${unresolvable.ref} does not point at an entity before it. ` +
        "Link only to an earlier fixture, or an earlier item of the same list.",
    },
  ];
}

/** Each fixture no declared type of its name accepts, on its row at the refused path. */
function fixtureTypeProblems({
  values,
  rows,
  fixtureTypes,
}: {
  values: RunParameterValues;
  rows: ReadonlyMap<string, number>;
  fixtureTypes: readonly ConnectorFixtureType[];
}): ParameterDraftProblem[] {
  return Object.entries(values).flatMap(([name, value]): ParameterDraftProblem[] => {
    if (!isFixtureValue(value)) return [];
    const refusal = fixtureRefusal({
      value,
      types: fixtureTypes.filter((type) => type.name === name),
    });
    if (!refusal) return [];
    return [
      {
        ...rowField(rows.get(name)),
        path: refusal.path,
        message: `${refusal.path} ${refusal.reason}`,
      },
    ];
  });
}

/**
 * Where each field of each entity comes from: `scenario` when it is set, `default` when the fill
 * adds the schema's default, `setup` when setup generates it, `missing` when it is required with
 * no default. One list per entity; a value of the wrong shape has none.
 */
export function fixtureFieldSources({
  value,
  type,
}: {
  value: unknown;
  type: ConnectorFixtureType;
}): FixtureFieldStatus[][] {
  const entities = entitiesOf({ value, list: type.list });
  const properties = type.schema.properties ?? {};
  const required = new Set(type.schema.required ?? []);
  return entities.map((entity) => {
    if (!isJsonObject(entity)) return [];
    const declared = Object.entries(properties).map(([field, node]): FixtureFieldStatus => {
      if (Object.hasOwn(entity, field)) return { field, source: "scenario" };
      if (node.default !== undefined) return { field, source: "default", value: node.default };
      return {
        field,
        source: required.has(field) ? "missing" : "setup",
        value: emptyValueOf(node),
      };
    });
    const extra = Object.keys(entity)
      .filter((field) => !Object.hasOwn(properties, field))
      .map((field): FixtureFieldStatus => ({ field, source: "scenario" }));
    return [...declared, ...extra];
  });
}

/** The entities a fixture holds, or none when it has the wrong shape for its type. */
function entitiesOf({ value, list }: { value: unknown; list: boolean }): unknown[] {
  if (list) return Array.isArray(value) ? value : [];
  return isJsonObject(value) ? [value] : [];
}

/** A fixture's JSON with one field set on one entity; nothing while the JSON does not parse. */
export function withFixtureField({
  json,
  entity,
  field,
  value,
}: {
  json: string;
  /** The entity's place in a list fixture; ignored for a single one. */
  entity: number;
  field: string;
  value: FixtureJsonValue;
}): string | undefined {
  const parsed = parseFixtureJson(json);
  if (!parsed.ok) return undefined;
  const fixture = parsed.value;
  const target = Array.isArray(fixture) ? fixture[entity] : fixture;
  if (!isJsonObject(target)) return undefined;
  target[field] = value;
  return fixtureJson(fixture);
}

/** What a new fixture of a type starts as: one empty entity, in a list when the type is one. */
export function newFixtureJson(type: ConnectorFixtureType | undefined): string {
  return type?.list ? "[{}]" : "{}";
}

/** The fixture types every connector of the project declares, each with its connector's name. */
export function declaredFixtureTypesOf(
  agents: readonly {
    name?: string | undefined;
    type?: string | undefined;
    fixtureTypes?: readonly ConnectorFixtureType[] | undefined;
  }[],
): DeclaredFixtureType[] {
  return agents
    .filter((agent) => agent.type === "connector")
    .flatMap((agent) =>
      (agent.fixtureTypes ?? []).map((type) => ({ agentName: agent.name ?? "", type })),
    );
}

/** The declared type a fixture's field line reads: the first that accepts it, else the first. */
export function fieldTypeFor({
  value,
  types,
}: {
  value: unknown;
  types: readonly ConnectorFixtureType[];
}): ConnectorFixtureType | undefined {
  return types.find((type) => fillFixture({ value, type }).ok) ?? types[0];
}

/** A fixture value as the editor shows it. */
function fixtureJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export type ParsedJson = { ok: true; value: FixtureJsonValue } | { ok: false; message: string };

/** A fixture's JSON text, read, or why it does not parse. */
export function parseFixtureJson(text: string): ParsedJson {
  try {
    return { ok: true, value: JSON.parse(text) as FixtureJsonValue };
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : "";
    return { ok: false, message: `Not valid JSON${detail}` };
  }
}

function isJsonObject(value: unknown): value is Record<string, FixtureJsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One object, or a list of objects: the only shapes a fixture takes. */
function isFixtureShape(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isJsonObject);
  return isJsonObject(value);
}

/** The rows a save reads: those with a name, each with its place in the draft. */
function namedRows(draft: ScenarioParameterDraft): { row: ScenarioParameterRow; index: number }[] {
  return draft.map((row, index) => ({ row, index })).filter(({ row }) => row.name.trim() !== "");
}

/** The draft's values by name, the row each name sits on, and what stops them being read. */
function readDraft(draft: ScenarioParameterDraft): {
  values: RunParameterValues;
  rows: Map<string, number>;
  problems: ParameterDraftProblem[];
} {
  const values: RunParameterValues = {};
  const rows = new Map<string, number>();
  const problems: ParameterDraftProblem[] = [];
  for (const [index, row] of draft.entries()) {
    const name = row.name.trim();
    if (name === "") {
      if (row.kind === "fixture") problems.push({ row: index, message: "Name the fixture" });
      continue;
    }
    if (rows.has(name)) {
      problems.push({ row: index, message: `"${name}" is declared more than once` });
      continue;
    }
    rows.set(name, index);
    const read = readRowValue(row);
    if (!read.ok) {
      problems.push({ row: index, message: read.message });
    } else if (read.value !== undefined) {
      values[name] = read.value;
    }
  }
  return { values, rows, problems };
}

/** A named row's value, none for a blank scalar, or why its fixture cannot be read. */
function readRowValue(
  row: ScenarioParameterRow,
): { ok: true; value: ScenarioParameterValue | undefined } | { ok: false; message: string } {
  if (row.kind === "scalar") {
    return { ok: true, value: row.raw === "" ? undefined : serializeScalarValue(row.raw) };
  }
  const parsed = parseFixtureJson(row.json);
  if (!parsed.ok) return parsed;
  if (!isFixtureShape(parsed.value)) return { ok: false, message: NOT_A_FIXTURE };
  return { ok: true, value: parsed.value as ScenarioParameterValue };
}

/** The first refusal when no declared type accepts the fixture; nothing if one does or none is. */
function fixtureRefusal({
  value,
  types,
}: {
  value: unknown;
  types: readonly ConnectorFixtureType[];
}): { path: string; reason: string } | undefined {
  const results = types.map((type) => fillFixture({ value, type }));
  if (results.length === 0 || results.some((result) => result.ok)) return undefined;
  const [first] = results;
  return first && !first.ok ? { path: first.path, reason: first.reason } : undefined;
}

function rowField(row: number | undefined): { row?: number } {
  return row === undefined ? {} : { row };
}

/** A schema-issue path read like a `$ref`: `users[0].role`. */
function pathText(name: string, rest: readonly PropertyKey[]): string {
  return rest.reduce<string>(
    (text, key) => (typeof key === "number" ? `${text}[${key}]` : `${text}.${String(key)}`),
    name,
  );
}

/** What clicking a field with no default adds: its first option, or an empty value of its type. */
function emptyValueOf(node: FixtureJsonSchema): FixtureJsonValue {
  if (node.enum && node.enum.length > 0) return node.enum[0] ?? null;
  switch (node.type) {
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "object":
      return {};
    case "array":
      return [];
    default:
      return null;
  }
}

/**
 * One declaration read off a row. A row carries the name and the default alone; what else the
 * case already said about the name, its description, type and options, stays.
 */
function declarationOf({
  row,
  known,
}: {
  row: ScenarioParameterRow;
  known: ScenarioParameterDefinition | undefined;
}): ScenarioParameterDefinition {
  const name = row.name.trim();
  const { description, type, options } = known ?? {};
  if (row.kind === "fixture") {
    const parsed = parseFixtureJson(row.json);
    const fixture = parsed.ok && isFixtureShape(parsed.value) ? parsed.value : undefined;
    return {
      name,
      ...(description ? { description } : {}),
      ...(fixture === undefined ? {} : { defaultValue: fixture as ScenarioParameterValue }),
    };
  }
  const defaultValue = type
    ? serializeOptionalTypedScalarValue({ raw: row.raw, type })
    : serializeOptionalScalarValue(row.raw);
  return {
    name,
    ...(description ? { description } : {}),
    ...(type ? { type } : {}),
    ...(options ? { options } : {}),
    ...(defaultValue === undefined ? {} : { defaultValue }),
  };
}

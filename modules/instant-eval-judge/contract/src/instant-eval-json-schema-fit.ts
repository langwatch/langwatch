/**
 * Whether a decision can fill a caller's JSON schema without inventing anything, and how: which
 * question to ask, how the answer becomes JSON. A refusal means "send it to an LLM".
 * Nothing calls it until the chat endpoint exists.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  type InstantEvalQuestion,
  type InstantEvalVerdict,
} from "./instant-eval-judge.api.ts";

/** Why a schema is not filled from a decision, in the order the checks run. */
export const INSTANT_EVAL_JSON_SCHEMA_REFUSALS = [
  "root_not_object",
  "unsupported_keyword",
  "invalid_schema",
  "required_field_undeclared",
  "unsafe_name",
  "reference",
  "union",
  "nullable",
  "nested_value",
  "free_text",
  "number_meaning_unknown",
  "unusable_choices",
  "more_than_one_verdict",
  "no_verdict",
] as const;

export type InstantEvalJsonSchemaRefusal = (typeof INSTANT_EVAL_JSON_SCHEMA_REFUSALS)[number];

/** Why a verdict could not be written out; the endpoint treats each as "ask an LLM". */
export type InstantEvalJsonSchemaNotFilled =
  | "no_answer"
  | "choice_not_offered"
  | "probability_out_of_range"
  | "score_not_a_probability";

/** Who answered the verdict: a decision backend, whose probability is real, or an LLM's 1 or 0. */
export type InstantEvalJsonSchemaAnsweredBy = "decision" | "llm";

export type InstantEvalJsonSchemaFilling =
  | Readonly<{ outcome: "filled"; content: string }>
  | Readonly<{ outcome: "not_filled"; reason: InstantEvalJsonSchemaNotFilled }>;

export type InstantEvalJsonSchemaFit =
  | Readonly<{
      outcome: "fits";
      /** Ask this of a decision backend. */
      question: InstantEvalQuestion;
      /** The property the decision fills. */
      verdictField: string;
      /** Set when a probability will be written into a score property. */
      scoreField?: string;
      /** The JSON text of the message content for what the backend answered. */
      fill(input: {
        verdict: InstantEvalVerdict;
        answeredBy: InstantEvalJsonSchemaAnsweredBy;
      }): InstantEvalJsonSchemaFilling;
    }>
  | Readonly<{ outcome: "refused"; reason: InstantEvalJsonSchemaRefusal }>;

type Json = Record<string, unknown>;
type Scalar = string | number | boolean;

/** What one property turns out to be. `unfillable` carries what to refuse with if it is needed. */
type Shape =
  | Readonly<{ kind: "boolean" }>
  | Readonly<{ kind: "choices"; options: readonly string[] }>
  | Readonly<{ kind: "constant"; value: Scalar }>
  | Readonly<{ kind: "number" }>
  | Readonly<{ kind: "unfillable"; reason: InstantEvalJsonSchemaRefusal }>;

type Field = Readonly<{ name: string; schema: Json; shape: Shape; isRequired: boolean }>;

const ROOT_KEYWORDS = [
  "type",
  "properties",
  "required",
  "additionalProperties",
  "$defs",
  "definitions",
  "$schema",
  "$id",
  "title",
  "description",
  "default",
  "examples",
  "$comment",
];

const ANNOTATIONS = [
  "title",
  "description",
  "default",
  "examples",
  "$comment",
  "deprecated",
  "readOnly",
  "writeOnly",
];

const REFERENCE_KEYWORDS = ["$ref", "$dynamicRef", "$recursiveRef"];
const UNION_KEYWORDS = ["anyOf", "oneOf", "allOf", "not", "if", "then", "else"];
const TYPE_NAMES = ["string", "number", "integer", "boolean", "object", "array", "null"];
const VERDICT_NAMES = ["passed", "pass", "success"];
const SCORE_NAME = "score";
const UNSAFE_NAME = "__proto__";
/** Titles that say nothing about what a number means. */
const GENERIC_TITLES = ["verdict", "result", "response", "output", "answer"];
/** The drafts the answer check can read. */
const SUPPORTED_DRAFT =
  /^https?:\/\/json-schema\.org\/(draft-07|draft\/2019-09|draft\/2020-12)\/schema#?$/;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own({ record, key }: { record: Json; key: string }): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function has({ record, key }: { record: Json; key: string }): boolean {
  return Object.hasOwn(record, key);
}

function isScalar(value: unknown): value is Scalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function refused(reason: InstantEvalJsonSchemaRefusal): InstantEvalJsonSchemaFit {
  return { outcome: "refused", reason };
}

/**
 * Whether a decision can fill `schema` (a `response_format.json_schema.schema`, as parsed JSON),
 * and what to ask. Never throws, never recurses, never reads the messages and does no IO.
 */
export function fitInstantEvalJsonSchema({
  schema,
  questionId,
  instructions,
}: {
  schema: unknown;
  questionId: string;
  instructions: string;
}): InstantEvalJsonSchemaFit {
  const root = readRoot(schema);
  if (typeof root === "string") return refused(root);
  const fields = readFields(root);
  if (typeof fields === "string") return refused(fields);
  const refusal = findRequiredRefusal(fields);
  if (refusal) return refused(refusal);
  const chosen = chooseVerdict(fields);
  if (typeof chosen === "string") return refused(chosen);
  return buildFit({ root, fields, verdict: chosen, questionId, instructions });
}

type Root = Readonly<{ schema: Json; properties: Json; required: ReadonlySet<string> }>;

/** The root's own checks: a refusal name, or the root with its properties and required names. */
function readRoot(schema: unknown): Root | InstantEvalJsonSchemaRefusal {
  if (!isRecord(schema) || own({ record: schema, key: "type" }) !== "object") {
    return "root_not_object";
  }
  const keys = Object.keys(schema);
  const additional = own({ record: schema, key: "additionalProperties" });
  if (keys.some((key) => !ROOT_KEYWORDS.includes(key))) return "unsupported_keyword";
  if (additional !== undefined && typeof additional !== "boolean") return "unsupported_keyword";
  if (hasInvalidText(schema)) return "invalid_schema";
  const identity = findIdentityRefusal(schema);
  if (identity) return identity;
  const definitions = ["$defs", "definitions"].map((key) => own({ record: schema, key }));
  if (definitions.some((one) => one !== undefined && !isRecord(one))) return "invalid_schema";
  const declared = own({ record: schema, key: "properties" });
  const properties = declared === undefined ? {} : declared;
  if (!isRecord(properties)) return "invalid_schema";
  const required = readRequired(own({ record: schema, key: "required" }));
  if (required === "invalid") return "invalid_schema";
  if ([...required].some((name) => !Object.hasOwn(properties, name))) {
    return "required_field_undeclared";
  }
  return { schema, properties, required };
}

/** `$schema` and `$id` must be text, and `$schema` a draft the answer check can read. */
function findIdentityRefusal(schema: Json): InstantEvalJsonSchemaRefusal | undefined {
  const [draft, id] = ["$schema", "$id"].map((key) => own({ record: schema, key }));
  if ([draft, id].some((one) => one !== undefined && typeof one !== "string")) {
    return "invalid_schema";
  }
  return typeof draft === "string" && !SUPPORTED_DRAFT.test(draft)
    ? "unsupported_keyword"
    : undefined;
}

function readRequired(value: unknown): ReadonlySet<string> | "invalid" {
  if (value === undefined) return new Set();
  if (!Array.isArray(value) || value.some((name) => typeof name !== "string")) return "invalid";
  const names = new Set(value as string[]);
  return names.size === value.length ? names : "invalid";
}

/** Every property, in the caller's order, or the first refusal that applies to a property. */
function readFields({
  properties,
  required,
}: Root): readonly Field[] | InstantEvalJsonSchemaRefusal {
  const fields: Field[] = [];
  for (const [name, schema] of Object.entries(properties)) {
    if (typeof schema !== "boolean" && !isRecord(schema)) return "invalid_schema";
    if (name === UNSAFE_NAME) return "unsafe_name";
    const shape = typeof schema === "boolean" ? booleanSchemaShape(schema) : shapeOf(schema);
    if (shape.kind === "unfillable" && isGlobalRefusal(shape.reason)) return shape.reason;
    fields.push({
      name,
      schema: isRecord(schema) ? schema : {},
      shape,
      isRequired: required.has(name),
    });
  }
  return fields;
}

/** Faults in the schema itself, which no optional position excuses. */
function isGlobalRefusal(reason: InstantEvalJsonSchemaRefusal): boolean {
  return reason === "invalid_schema" || reason === "unsafe_name";
}

/** The first required property nothing can fill; a required number is a score or unknown. */
function findRequiredRefusal(fields: readonly Field[]): InstantEvalJsonSchemaRefusal | undefined {
  for (const field of fields) {
    if (!field.isRequired) continue;
    if (field.shape.kind === "unfillable") return field.shape.reason;
    if (field.shape.kind === "number" && field.name !== SCORE_NAME) {
      return "number_meaning_unknown";
    }
  }
  return undefined;
}

const unfillable = (reason: InstantEvalJsonSchemaRefusal): Shape => ({
  kind: "unfillable",
  reason,
});

/** A `true` or `false` property schema is legal, but nothing can be written for it. */
const booleanSchemaShape = (schema: boolean): Shape =>
  unfillable(schema ? "free_text" : "unsupported_keyword");

/** The shape of one property's schema, checked in the refusal order. */
function shapeOf(schema: Json): Shape {
  const keys = Object.keys(schema);
  const types = readTypes(schema);
  if (hasInvalidText(schema)) return unfillable("invalid_schema");
  if (types === "invalid" || hasInvalidEnum(schema) || hasInvalidConst({ schema, types })) {
    return unfillable("invalid_schema");
  }
  if (keys.some((key) => REFERENCE_KEYWORDS.includes(key))) return unfillable("reference");
  if (keys.some((key) => UNION_KEYWORDS.includes(key))) return unfillable("union");
  if (isNullable({ schema, types })) return unfillable("nullable");
  if (types.length > 1) return unfillable("union");
  return shapeOfSingleType({ schema, type: types[0] });
}

/** A title or description that is not a string is not a valid schema. */
function hasInvalidText(schema: Json): boolean {
  return ["title", "description"].some((key) => {
    const text = own({ record: schema, key });
    return text !== undefined && typeof text !== "string";
  });
}

/** The declared types, an empty list when none are declared, or "invalid". */
function readTypes(schema: Json): readonly string[] | "invalid" {
  const type = own({ record: schema, key: "type" });
  if (type === undefined) return [];
  const list = Array.isArray(type) ? type : [type];
  const isValid = list.length > 0 && list.every((one) => TYPE_NAMES.includes(one as string));
  return isValid ? (list as string[]) : "invalid";
}

function hasInvalidEnum(schema: Json): boolean {
  const list = own({ record: schema, key: "enum" });
  if (list === undefined) return false;
  if (!Array.isArray(list) || list.length === 0) return true;
  const scalars = list.filter(isScalar);
  return new Set(scalars).size !== scalars.length || list.some(isNonFinite);
}

/** JSON text such as 1e400 parses to Infinity, which JSON.stringify would write as null. */
const isNonFinite = (value: unknown): boolean =>
  typeof value === "number" && !Number.isFinite(value);

function hasInvalidConst({ schema, types }: { schema: Json; types: readonly string[] }): boolean {
  if (!has({ record: schema, key: "const" })) return false;
  const value = own({ record: schema, key: "const" });
  if (isNonFinite(value)) return true;
  return isScalar(value) && types.length > 0 && !types.some((type) => isOfType({ value, type }));
}

function isOfType({ value, type }: { value: Scalar; type: string }): boolean {
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

function isNullable({ schema, types }: { schema: Json; types: readonly string[] }): boolean {
  if (types.includes("null") || own({ record: schema, key: "nullable" }) === true) return true;
  if (own({ record: schema, key: "const" }) === null) return true;
  const list = own({ record: schema, key: "enum" });
  return Array.isArray(list) && list.includes(null);
}

function shapeOfSingleType({ schema, type }: { schema: Json; type: string | undefined }): Shape {
  if (has({ record: schema, key: "const" }) && has({ record: schema, key: "enum" })) {
    return unfillable("unsupported_keyword");
  }
  if (has({ record: schema, key: "const" })) {
    return constantOf({ schema, value: own({ record: schema, key: "const" }) });
  }
  if (has({ record: schema, key: "enum" })) return shapeOfEnum({ schema, type });
  if (type === "object" || type === "array") return unfillable("nested_value");
  if (type === undefined) return shapeOfUntyped(schema);
  if (type === "string") return unfillable("free_text");
  if (type === "number") return { kind: "number" };
  if (type === "integer") return unfillable("number_meaning_unknown");
  return onlyAnnotated({ schema, allowed: ["type"], shape: { kind: "boolean" } });
}

/** No type and no enum or const: a nested shape if it says so, else anything at all. */
function shapeOfUntyped(schema: Json): Shape {
  const keys = Object.keys(schema);
  return keys.some((key) => ["properties", "items", "additionalProperties"].includes(key))
    ? unfillable("nested_value")
    : unfillable("free_text");
}

function onlyAnnotated({
  schema,
  allowed,
  shape,
}: {
  schema: Json;
  allowed: readonly string[];
  shape: Shape;
}): Shape {
  const isKnown = Object.keys(schema).every(
    (key) => allowed.includes(key) || ANNOTATIONS.includes(key),
  );
  return isKnown ? shape : unfillable("unsupported_keyword");
}

/** JSON.parse has already rounded such an integer, so writing it back would change it. */
const isUnsafeInteger = (value: unknown): boolean =>
  typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value);

function constantOf({ schema, value }: { schema: Json; value: unknown }): Shape {
  if (!isScalar(value)) return unfillable("nested_value");
  if (isUnsafeInteger(value)) return unfillable("unsupported_keyword");
  return onlyAnnotated({ schema, allowed: ["type", "const"], shape: { kind: "constant", value } });
}

function shapeOfEnum({ schema, type }: { schema: Json; type: string | undefined }): Shape {
  const list = own({ record: schema, key: "enum" }) as unknown[];
  if (list.some((value) => !isScalar(value))) return unfillable("nested_value");
  const values = list as Scalar[];
  if (values.length === 1) {
    const [value] = values;
    if (isUnsafeInteger(value)) return unfillable("unsupported_keyword");
    if (value !== undefined && (type === undefined || isOfType({ value, type }))) {
      return onlyAnnotated({
        schema,
        allowed: ["type", "enum"],
        shape: { kind: "constant", value },
      });
    }
    return unfillable("invalid_schema");
  }
  if (type !== undefined && type !== "string") return unfillable("unusable_choices");
  return shapeOfChoices({ schema, values });
}

function shapeOfChoices({ schema, values }: { schema: Json; values: readonly Scalar[] }): Shape {
  const options = values.filter((value): value is string => typeof value === "string");
  if (options.includes(UNSAFE_NAME)) return unfillable("unsafe_name");
  const isUsable =
    options.length === values.length &&
    options.length <= INSTANT_EVAL_CLASSIFIER_LIMITS.maxCategoryOptions &&
    options.every((option) => option.trim() !== "");
  if (!isUsable) return unfillable("unusable_choices");
  return onlyAnnotated({ schema, allowed: ["type", "enum"], shape: { kind: "choices", options } });
}

const isCandidate = (field: Field): boolean =>
  field.shape.kind === "boolean" || field.shape.kind === "choices";

/** The one property the decision fills, or the refusal for having none or several. */
function chooseVerdict(fields: readonly Field[]): Field | InstantEvalJsonSchemaRefusal {
  const required = fields.filter((field) => field.isRequired && isCandidate(field));
  const pool = required.length > 0 ? required : fields.filter(isCandidate);
  const [first] = pool;
  if (first === undefined) return "no_verdict";
  return pool.length > 1 ? "more_than_one_verdict" : first;
}

/** One property of the answer: where it goes and how it is written. */
type Filler = Readonly<{ name: string; value(verdict: InstantEvalVerdict): unknown }>;

function buildFit({
  root,
  fields,
  verdict,
  questionId,
  instructions,
}: {
  root: Root;
  fields: readonly Field[];
  verdict: Field;
  questionId: string;
  instructions: string;
}): InstantEvalJsonSchemaFit {
  const scoreField = findScoreField({ root, fields, verdict });
  const isScoreUnread = fields.some(
    (field) => field.isRequired && field.shape.kind === "number" && field.name !== scoreField,
  );
  if (isScoreUnread) return refused("number_meaning_unknown");
  const fillers = fields.flatMap((field) =>
    fillerOf({ field, verdict, isScore: field.name === scoreField }),
  );
  const question = questionOf({ root, fields, verdict, questionId, instructions });
  return {
    outcome: "fits",
    question,
    verdictField: verdict.name,
    ...(scoreField === undefined ? {} : { scoreField }),
    fill: ({ verdict: answer, answeredBy }) =>
      fillWith({
        fillers,
        verdict,
        question,
        answer,
        answeredBy,
        hasScore: scoreField !== undefined,
      }),
  };
}

/** The score property, only when every condition for it meaning P(yes) holds. */
function findScoreField({
  root,
  fields,
  verdict,
}: {
  root: Root;
  fields: readonly Field[];
  verdict: Field;
}): string | undefined {
  const score = fields.find((f) => f.name === SCORE_NAME && f.shape.kind === "number");
  if (!score || verdict.shape.kind !== "boolean") return undefined;
  if (!VERDICT_NAMES.includes(verdict.name.toLowerCase())) return undefined;
  const isDescribed = [root.schema, ...fields.map((f) => f.schema)].some((schema) =>
    ["description", "$comment", "examples"].some((key) => has({ record: schema, key })),
  );
  const isAlone = fields.every((f) => f === verdict || f === score || f.shape.kind !== "constant");
  if (isDescribed || !isAlone || !isOwnTitle({ field: verdict })) return undefined;
  if (hasOtherMeaning({ root, fields, score, verdict })) return undefined;
  if (!isPlainUnitScore(score.schema)) return undefined;
  return score.name;
}

/** Words elsewhere in the schema that may give the number another meaning. */
function hasOtherMeaning({
  root,
  fields,
  score,
  verdict,
}: {
  root: Root;
  fields: readonly Field[];
  score: Field;
  verdict: Field;
}): boolean {
  const rootTitle = own({ record: root.schema, key: "title" });
  if (rootTitle !== undefined && !isNeutralRootTitle({ title: rootTitle, verdict })) return true;
  return fields.some(
    (f) => f !== score && (f.shape.kind === "choices" || !isOwnTitle({ field: f })),
  );
}

/** A root title is neutral when it is the verdict's name or one of a few generic names. */
function isNeutralRootTitle({ title, verdict }: { title: unknown; verdict: Field }): boolean {
  if (typeof title !== "string") return false;
  const name = squash(title);
  return name === "" || name === squash(verdict.name) || GENERIC_TITLES.includes(name);
}

/** A title that says more than the property's own name may carry a meaning for the number. */
function isOwnTitle({ field }: { field: Field }): boolean {
  const title = own({ record: field.schema, key: "title" });
  return title === undefined || (typeof title === "string" && squash(title) === squash(field.name));
}

const squash = (text: string): string => text.toLowerCase().replace(/[\s_]+/g, "");

function isPlainUnitScore(schema: Json): boolean {
  const keys = Object.keys(schema).filter((key) => !ANNOTATIONS.includes(key));
  return (
    isOwnTitle({
      field: { name: "score", schema, shape: { kind: "number" }, isRequired: false },
    }) &&
    keys.length === 3 &&
    own({ record: schema, key: "type" }) === "number" &&
    own({ record: schema, key: "minimum" }) === 0 &&
    own({ record: schema, key: "maximum" }) === 1
  );
}

function fillerOf({
  field,
  verdict,
  isScore,
}: {
  field: Field;
  verdict: Field;
  isScore: boolean;
}): Filler[] {
  const { shape, name } = field;
  if (field === verdict) {
    return [{ name, value: (answer) => (shape.kind === "boolean" ? isYes(answer) : answer.label) }];
  }
  if (isScore) return [{ name, value: (answer) => answer.probability }];
  if (shape.kind === "constant" && field.isRequired) return [{ name, value: () => shape.value }];
  return [];
}

const isYes = (answer: InstantEvalVerdict): boolean => (answer.probability ?? 0) >= 0.5;

function fillWith({
  fillers,
  verdict,
  question,
  answer,
  answeredBy,
  hasScore,
}: {
  fillers: readonly Filler[];
  verdict: Field;
  question: InstantEvalQuestion;
  answer: InstantEvalVerdict;
  answeredBy: InstantEvalJsonSchemaAnsweredBy;
  hasScore: boolean;
}): InstantEvalJsonSchemaFilling {
  const problem = findAnswerProblem({ verdict, question, answer });
  if (!problem && hasScore && answeredBy !== "decision") {
    return { outcome: "not_filled", reason: "score_not_a_probability" };
  }
  if (problem) return { outcome: "not_filled", reason: problem };
  const content = JSON.stringify(
    Object.fromEntries(fillers.map((filler) => [filler.name, filler.value(answer)])),
  );
  return { outcome: "filled", content };
}

function findAnswerProblem({
  verdict,
  question,
  answer,
}: {
  verdict: Field;
  question: InstantEvalQuestion;
  answer: InstantEvalVerdict;
}): InstantEvalJsonSchemaNotFilled | undefined {
  if (answer.isInconclusive || answer.questionId !== question.id) return "no_answer";
  if (verdict.shape.kind === "choices") {
    if (typeof answer.label !== "string") return "no_answer";
    return verdict.shape.options.includes(answer.label) ? undefined : "choice_not_offered";
  }
  const { probability } = answer;
  if (typeof probability !== "number") return "no_answer";
  return Number.isFinite(probability) && probability >= 0 && probability <= 1
    ? undefined
    : "probability_out_of_range";
}

function described({ label, schema }: { label: string; schema: Json }): string[] {
  const text = own({ record: schema, key: "description" });
  return typeof text === "string" && text !== "" ? [`${label}: ${text}`] : [];
}

function titled({ field }: { field: Field }): string[] {
  const title = own({ record: field.schema, key: "title" });
  const isTelling = typeof title === "string" && title !== "" && !isOwnTitle({ field });
  return isTelling ? [`Title of the field ${JSON.stringify(field.name)}: ${title}`] : [];
}

/** What a constant field says, written or not, so two metrics are never asked alike. */
function constantLines({ field }: { field: Field }): string[] {
  const { shape, name } = field;
  if (shape.kind !== "constant") return [];
  const quoted = JSON.stringify(name);
  const line = field.isRequired
    ? `The answer also says ${quoted}: ${JSON.stringify(shape.value)}`
    : `The field ${quoted} can only be ${JSON.stringify(shape.value)}`;
  return [
    line,
    ...titled({ field }),
    ...described({ label: `About the field ${quoted}`, schema: field.schema }),
  ];
}

/** The caller's instructions, then the property the answer fills and the words they wrote on it. */
function questionOf({
  root,
  fields,
  verdict,
  questionId,
  instructions,
}: {
  root: Root;
  fields: readonly Field[];
  verdict: Field;
  questionId: string;
  instructions: string;
}): InstantEvalQuestion {
  const rootTitle = own({ record: root.schema, key: "title" });
  const isRootTitleTelling =
    typeof rootTitle === "string" && rootTitle !== "" && squash(rootTitle) !== squash(verdict.name);
  const constants = fields.flatMap((field) => constantLines({ field }));
  const text = [
    instructions,
    `The answer fills the field ${JSON.stringify(verdict.name)}.`,
    ...(isRootTitleTelling ? [`Title of the whole answer: ${rootTitle}`] : []),
    ...constants,
    ...described({ label: "About the whole answer", schema: root.schema }),
    ...titled({ field: verdict }),
    ...described({
      label: `About the field ${JSON.stringify(verdict.name)}`,
      schema: verdict.schema,
    }),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  if (verdict.shape.kind === "choices") {
    const options = verdict.shape.options.map((name) => ({ name, description: name }));
    return { id: questionId, kind: "category", instructions: text, options };
  }
  return { id: questionId, kind: "boolean", instructions: text };
}

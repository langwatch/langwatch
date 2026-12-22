import safe from "safe-regex2";

import {
  normalizePreconditionTraceData,
  PRECONDITION_FIELD_MATCHERS,
  type PreconditionField,
  type PreconditionTraceData,
} from "./analytics.precondition-matchers.ts";

/**
 * One precondition matcher for every path: the monitor editor's field picker, the sample preview
 * and the run on the worker all read this file, so a field cannot preview as matching and then
 * never fire. @see specs/monitors/online-evaluation-preconditions.feature
 */
export const PRECONDITION_RULES = ["contains", "not_contains", "matches_regex", "is"] as const;

export type PreconditionRule = (typeof PRECONDITION_RULES)[number];

/** One stored precondition; `field` stays a plain string so a row from an older release reads. */
export type PreconditionCondition = Readonly<{
  field: string;
  rule: PreconditionRule;
  value: string;
  key?: string;
  subkey?: string;
}>;

const TEXT_RULES: readonly PreconditionRule[] = ["is", "contains", "not_contains", "matches_regex"];
const ONE_VALUE_RULES: readonly PreconditionRule[] = ["is"];
const ARRAY_RULES: readonly PreconditionRule[] = ["is", "contains", "not_contains"];
const NOT_A_PRECONDITION: readonly PreconditionRule[] = [];

/** The rules the editor offers per field; a field with none is not offered at all. */
export const PRECONDITION_FIELD_RULES: Readonly<
  Record<PreconditionField, readonly PreconditionRule[]>
> = {
  input: TEXT_RULES,
  output: TEXT_RULES,
  "traces.origin": ONE_VALUE_RULES,
  "traces.error": ONE_VALUE_RULES,
  "traces.name": NOT_A_PRECONDITION,
  "metadata.user_id": TEXT_RULES,
  "metadata.thread_id": TEXT_RULES,
  "metadata.customer_id": TEXT_RULES,
  "metadata.labels": ARRAY_RULES,
  "metadata.prompt_ids": ARRAY_RULES,
  "metadata.key": NOT_A_PRECONDITION,
  "metadata.value": TEXT_RULES,
  "spans.type": ONE_VALUE_RULES,
  "spans.model": ONE_VALUE_RULES,
  "topics.topics": ARRAY_RULES,
  "topics.subtopics": ARRAY_RULES,
  "evaluations.evaluator_id": NOT_A_PRECONDITION,
  "evaluations.evaluator_id.guardrails_only": NOT_A_PRECONDITION,
  "evaluations.evaluator_id.has_passed": NOT_A_PRECONDITION,
  "evaluations.evaluator_id.has_score": NOT_A_PRECONDITION,
  "evaluations.evaluator_id.has_label": NOT_A_PRECONDITION,
  "evaluations.passed": NOT_A_PRECONDITION,
  "evaluations.score": NOT_A_PRECONDITION,
  "evaluations.state": NOT_A_PRECONDITION,
  "evaluations.label": NOT_A_PRECONDITION,
  "events.event_type": ONE_VALUE_RULES,
  "events.metrics.key": ONE_VALUE_RULES,
  "events.metrics.value": NOT_A_PRECONDITION,
  "events.event_details.key": ONE_VALUE_RULES,
  "annotations.hasAnnotation": ONE_VALUE_RULES,
};

/** The fields the editor offers as preconditions, in registry order. */
export const PRECONDITION_OFFERED_FIELDS: readonly PreconditionField[] = (
  Object.keys(PRECONDITION_FIELD_RULES) as PreconditionField[]
).filter((field) => PRECONDITION_FIELD_RULES[field].length > 0);

/**
 * What a field reads on the trace: nothing, one text, a list, or the spellings of one text
 * (`metadata.value` can find the same key under several attribute names).
 */
type FieldReading =
  | Readonly<{ kind: "absent" }>
  | Readonly<{ kind: "text"; value: string }>
  | Readonly<{ kind: "list" | "spellings"; values: readonly string[] }>;

const ABSENT: FieldReading = { kind: "absent" };

const SPELLINGS_FIELDS: ReadonlySet<string> = new Set<PreconditionField>(["metadata.value"]);

function readField(condition: PreconditionCondition, data: PreconditionTraceData): FieldReading {
  if (!Object.hasOwn(PRECONDITION_FIELD_MATCHERS, condition.field)) return ABSENT;
  const matcher = PRECONDITION_FIELD_MATCHERS[condition.field as PreconditionField];
  const { value, key, subkey } = condition;
  const read = matcher?.({ data, value, key, subkey });
  if (read == null) return ABSENT;
  if (!Array.isArray(read)) return { kind: "text", value: read };
  return { kind: SPELLINGS_FIELDS.has(condition.field) ? "spellings" : "list", values: read };
}

function anyValue(reading: FieldReading, test: (value: string) => boolean): boolean {
  if (reading.kind === "absent") return false;
  return reading.kind === "text" ? test(reading.value) : reading.values.some(test);
}

/** The texts a regex runs against: a list only as its JSON text, as stored monitors always ran. */
function regexTexts(reading: FieldReading): readonly string[] {
  switch (reading.kind) {
    case "absent":
      return [];
    case "text":
      return [reading.value];
    case "list":
      return [JSON.stringify(reading.values)];
    case "spellings":
      return reading.values;
  }
}

/** So an anchored `^beta$` never hits the list `["alpha","beta"]`, while `beta` does. */
function matchesRegex(reading: FieldReading, pattern: string): boolean {
  if (reading.kind === "absent" || !safe(pattern)) return false;
  const texts = regexTexts(reading);
  try {
    return texts.some((text) => new RegExp(pattern, "gi").test(text));
  } catch {
    return false;
  }
}

/** Case-insensitive; a list passes on any element. Absent fails every rule but `not_contains`. */
function holds(rule: PreconditionRule, reading: FieldReading, conditionValue: string): boolean {
  const condition = conditionValue.toLowerCase();
  switch (rule) {
    case "is":
      return anyValue(reading, (item) => item.toLowerCase() === condition);
    case "contains":
      return anyValue(reading, (item) => item.toLowerCase().includes(condition));
    case "not_contains":
      return !anyValue(reading, (item) => item.toLowerCase().includes(condition));
    case "matches_regex":
      return matchesRegex(reading, conditionValue);
    default: {
      const _exhaustive: never = rule;
      return false;
    }
  }
}

/** Every precondition must hold (AND); an empty list holds for every trace. */
export function matchesPreconditions({
  traceData,
  preconditions,
}: {
  traceData: PreconditionTraceData;
  preconditions: readonly PreconditionCondition[];
}): boolean {
  const data = normalizePreconditionTraceData(traceData);
  return preconditions.every((condition) =>
    holds(condition.rule, readField(condition, data), condition.value),
  );
}

/** Whether a precondition reads the trace's events, which are fetched only on demand. */
export function preconditionsReadEvents(preconditions: readonly PreconditionCondition[]): boolean {
  return preconditions.some((condition) => condition.field.startsWith("events."));
}

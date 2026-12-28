import type { Named } from "@langwatch/module";
import { z } from "zod";

export const automationFilterFieldSchema = z.enum([
  "topics.topics",
  "topics.subtopics",
  "metadata.user_id",
  "metadata.thread_id",
  "metadata.customer_id",
  "metadata.labels",
  "metadata.key",
  "metadata.value",
  "metadata.prompt_ids",
  "traces.origin",
  "traces.error",
  "traces.name",
  "spans.type",
  "spans.model",
  "evaluations.evaluator_id",
  "evaluations.evaluator_id.guardrails_only",
  "evaluations.evaluator_id.has_passed",
  "evaluations.evaluator_id.has_score",
  "evaluations.evaluator_id.has_label",
  "evaluations.passed",
  "evaluations.score",
  "evaluations.state",
  "evaluations.label",
  "events.event_type",
  "events.metrics.key",
  "events.metrics.value",
  "events.event_details.key",
  "annotations.hasAnnotation",
]);

const automationFilterValueSchemaDefinition = z.union([
  z.array(z.string()),
  z.record(z.string(), z.array(z.string())),
  z.record(z.string(), z.record(z.string(), z.array(z.string()))),
]);
export interface AutomationFilterValueSchema extends Named<
  typeof automationFilterValueSchemaDefinition
> {}
export const automationFilterValueSchema: AutomationFilterValueSchema =
  automationFilterValueSchemaDefinition;

const automationFiltersSchemaDefinition = z.partialRecord(
  automationFilterFieldSchema,
  automationFilterValueSchema,
);
export interface AutomationFiltersSchema extends Named<typeof automationFiltersSchemaDefinition> {}
export const automationFiltersSchema: AutomationFiltersSchema = automationFiltersSchemaDefinition;

const permissiveAutomationFiltersSchema = z.record(z.string(), automationFilterValueSchema);

const automationFiltersWireSchema = z.union([permissiveAutomationFiltersSchema, z.string()]);

export type AutomationFilterField = z.infer<typeof automationFilterFieldSchema>;
export type AutomationFilterValue = z.infer<typeof automationFilterValueSchema>;
export type AutomationFilters = z.infer<typeof automationFiltersSchema>;

export function parseAutomationFiltersWire(value: unknown): AutomationFilters {
  const wire = automationFiltersWireSchema.safeParse(value);
  if (!wire.success) {
    return {};
  }

  const canonical = permissiveAutomationFiltersSchema.safeParse(wire.data);
  if (canonical.success) {
    return sanitizeAutomationFilters(canonical.data);
  }

  const candidate = z.string().parse(wire.data);

  let decoded: unknown;
  try {
    decoded = JSON.parse(candidate);
  } catch {
    return {};
  }

  const parsed = permissiveAutomationFiltersSchema.safeParse(decoded);
  return parsed.success ? sanitizeAutomationFilters(parsed.data) : {};
}

export function sanitizeAutomationFilters(
  filters: Readonly<Partial<Record<string, AutomationFilterValue>>>,
): AutomationFilters {
  const parsed = automationFiltersSchema.safeParse(filters);
  if (parsed.success) {
    return parsed.data;
  }

  const sanitized: AutomationFilters = {};
  for (const [field, value] of Object.entries(filters)) {
    if (value === void 0) {
      continue;
    }

    const entry = automationFiltersSchema.safeParse({ [field]: value });
    if (entry.success) {
      Object.assign(sanitized, entry.data);
    }
  }

  return sanitized;
}

/*
 * Conditions in a trigger's structured filters that can never match a result: an evaluation
 * state no evaluation reports, or a score range whose bounds cannot hold. A save refuses them
 * and the list and view flag a stored one. Spec: specs/unmatchable-conditions.feature.
 */

/** The states an evaluation reports; a state condition naming any other matches nothing. */
export const EVALUATION_RUN_STATES = [
  "scheduled",
  "in_progress",
  "processed",
  "error",
  "skipped",
] as const;

/** Why a condition can never match. */
export type UnmatchableFilterReason = "unknown_state" | "invalid_score_range";

/** One condition that can never match, with the value as stored. */
export interface UnmatchableFilterValue {
  field: "evaluations.state" | "evaluations.score";
  /** The monitor (and subkey) the condition selects results by. */
  keys: string[];
  value: string;
  reason: UnmatchableFilterReason;
  /** Another value of the same condition can still match, so only this alternative is dead. */
  othersMatch: boolean;
}

/** A score range as the match preview reads it: two finite bounds, the lower one first. */
export function parseScoreRange(values: readonly unknown[]): { min: number; max: number } | null {
  if (values.length !== 2) return null;
  const [min, max] = values.map((value) => Number.parseFloat(String(value)));
  if (min === undefined || max === undefined) return null;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return null;
  return { min, max };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every leaf list under a keyed field, with the keys that lead to it. */
function leavesOf(value: unknown): { keys: string[]; values: unknown[] }[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    if (Array.isArray(inner)) return [{ keys: [key], values: inner }];
    if (!isRecord(inner)) return [];
    return Object.entries(inner).flatMap(([subKey, leaf]) =>
      Array.isArray(leaf) ? [{ keys: [key, subKey], values: leaf }] : [],
    );
  });
}

const KNOWN_STATES: ReadonlySet<string> = new Set(EVALUATION_RUN_STATES);

function unknownStates(value: unknown): UnmatchableFilterValue[] {
  return leavesOf(value).flatMap(({ keys, values }) => {
    const states = values.map(String);
    const othersMatch = states.some((state) => KNOWN_STATES.has(state));
    return states
      .filter((state) => !KNOWN_STATES.has(state))
      .map((state) => ({
        field: "evaluations.state" as const,
        keys,
        value: state,
        reason: "unknown_state" as const,
        othersMatch,
      }));
  });
}

/**
 * A score leaf of one value is the legacy exact score and still matches; any other leaf needs two
 * finite bounds, the lower first, as the preview and the matcher both read them.
 */
function holdsAScore(values: readonly unknown[]): boolean {
  if (values.length !== 1) return parseScoreRange(values) !== null;
  return Number.isFinite(Number.parseFloat(String(values[0])));
}

function invalidScoreRanges(value: unknown): UnmatchableFilterValue[] {
  return leavesOf(value).flatMap(({ keys, values }) => {
    if (values.length === 0) return [];
    if (holdsAScore(values)) return [];
    return [
      {
        field: "evaluations.score" as const,
        keys,
        value: values.map(String).join(", "),
        reason: "invalid_score_range" as const,
        othersMatch: false,
      },
    ];
  });
}

/** The conditions of these filters that can never match a result, in field order. */
export function findUnmatchableFilterValues(
  filters: Readonly<Record<string, unknown>>,
): UnmatchableFilterValue[] {
  return Object.entries(filters).flatMap(([field, value]) => {
    if (field === "evaluations.state") return unknownStates(value);
    if (field === "evaluations.score") return invalidScoreRanges(value);
    return [];
  });
}

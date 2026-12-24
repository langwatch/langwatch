import { type Instant, Temporal } from "@langwatch/time";

import { CADENCE_WINDOW_MS, type NotificationCadence } from "./cadences.ts";
import type { TriggerAction } from "./trigger.ts";

export const NOTIFY_TRIGGER_ACTIONS = new Set<TriggerAction>([
  "SEND_EMAIL",
  "SEND_SLACK_MESSAGE",
  "SEND_WEBHOOK",
]);

export const PERSIST_TRIGGER_ACTIONS = new Set<TriggerAction>([
  "ADD_TO_DATASET",
  "ADD_TO_ANNOTATION_QUEUE",
  "ADD_LABEL",
]);

/** Persist actions that write idempotently: no TriggerSent claim and no daily ceiling slot. */
export const UNCLAIMED_TRIGGER_ACTIONS = new Set<TriggerAction>(["ADD_LABEL"]);

export function computeScheduledFor(input: {
  action: TriggerAction;
  cadence: NotificationCadence;
  now: Instant;
}): Instant {
  if (PERSIST_TRIGGER_ACTIONS.has(input.action) || input.cadence === "immediate") {
    return input.now;
  }

  const windowMs = CADENCE_WINDOW_MS[input.cadence];
  // A stored cadence this build does not know degrades to immediate, as next-firing reads it,
  // rather than scheduling for NaN.
  if (!windowMs) return input.now;

  return Temporal.Instant.fromEpochMilliseconds(
    (Math.floor(input.now.epochMilliseconds / windowMs) + 1) * windowMs,
  );
}

/**
 * Whether a filter value contains an actual condition. Empty arrays and
 * objects are intentionally vacuous. Shared by the authoring boundary and
 * runaway containment so legacy rows keep their existing dispatch semantics.
 */
export function hasActionableTriggerFilters(filters: Record<string, unknown>): boolean {
  return Object.values(filters).some(hasActionableFilterValue);
}

function hasActionableFilterValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(hasActionableFilterValue);
}

/**
 * Grandfathered trace automations with no narrowing condition match every
 * trace. Alerts, reports, and graph-backed automations have their condition
 * elsewhere and must never be classified as this shape.
 */
export function isMatchEverythingTrigger(trigger: {
  triggerKind: string;
  customGraphId: string | null;
  filterQuery: string | null;
  filters: Record<string, unknown>;
}): boolean {
  if (trigger.triggerKind !== "AUTOMATION") return false;
  if (trigger.customGraphId) return false;
  if ((trigger.filterQuery ?? "").trim() !== "") return false;
  return !hasActionableTriggerFilters(trigger.filters);
}

/**
 * Filters that require evaluation results; split determines automation fire timing:
 * evaluation pipeline matches after results, trace pipeline skips.
 */
const EVALUATION_TRIGGER_FILTER_FIELDS: ReadonlySet<string> = new Set([
  "evaluations.evaluator_id",
  "evaluations.evaluator_id.guardrails_only",
  "evaluations.evaluator_id.has_passed",
  "evaluations.evaluator_id.has_score",
  "evaluations.evaluator_id.has_label",
  "evaluations.passed",
  "evaluations.score",
  "evaluations.state",
  "evaluations.label",
]);

/**
 * Whether any of a trigger's filters can only be decided after an
 * evaluation. The trace-alert subscriber uses this to leave such a
 * trigger to the evaluation pipeline instead of matching on the trace alone.
 */
export function triggerFiltersNeedEvaluation(filters: Record<string, unknown>): boolean {
  return Object.keys(filters).some((field) => EVALUATION_TRIGGER_FILTER_FIELDS.has(field));
}

/**
 * An automation in a personal project sends nothing unless whoever saved it last may look inside
 * (ADR-272). It is answered as paused for this reason, which is worked out and never stored.
 */
export const OWNER_HOLD_REASON = "owner_must_save";

/** What the owner, the one person who can open the project, reads about it. */
export const OWNER_HOLD_EXPLANATION =
  "This is a personal project and there is no record that you saved this automation last, " +
  "so it sends nothing. " +
  "Save this automation again to turn it back on.";

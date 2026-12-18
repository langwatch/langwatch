/**
 * The pure half of the silent migration (ADR-258): the rows statement a converted filter is
 * written as, the decision recorded for a conversion, and whether a stored decision still
 * covers a trigger. Spec: specs/trigger-query-migration.feature.
 */
import {
  TRIGGER_QUERY_MIGRATION_VERSION,
  triggerConditionSource,
  type TriggerMatchPlan,
  type TriggerQueryMigration,
  type TriggerQueryMigrationReason,
} from "@langwatch/automation-contract";

/** A converted condition: its statement and plan, or why it keeps the old path. */
export type TriggerQueryConversion =
  | Readonly<{ status: "adopted"; query: string; matchPlan: TriggerMatchPlan }>
  | Readonly<{ status: "not_adopted"; reason: TriggerQueryMigrationReason; field: string | null }>;

/** The old condition columns a conversion reads. */
export type TriggerOldCondition = Readonly<{
  filterQuery: string | null;
  filters: Readonly<Record<string, unknown>>;
}>;

export function notAdopted(
  reason: TriggerQueryMigrationReason,
  field: string | null = null,
): TriggerQueryConversion {
  return { status: "not_adopted", reason, field };
}

/** `SELECT TraceId FROM traces WHERE <c1> AND <c2> ...`: each condition one conjunct. */
export function traceRowsStatement(conditions: readonly string[]): string {
  return `SELECT TraceId FROM traces WHERE ${conditions.join(" AND ")}`;
}

/** The decision a conversion records, keyed to the old condition it was made on. */
export function queryMigrationOf(input: {
  conversion: TriggerQueryConversion;
  condition: TriggerOldCondition;
  checkedAt: number;
}): TriggerQueryMigration {
  const { conversion, condition, checkedAt } = input;
  const adopted = conversion.status === "adopted";
  return {
    version: TRIGGER_QUERY_MIGRATION_VERSION,
    status: conversion.status,
    reason: adopted ? null : conversion.reason,
    field: adopted ? null : conversion.field,
    checkedAt,
    source: triggerConditionSource(condition),
  };
}

/** Whether a trigger's stored decision was made on its current condition by this version. */
export function queryMigrationIsSettled(input: {
  queryMigration?: TriggerQueryMigration | null;
  filterQuery: string | null;
  filters: Readonly<Record<string, unknown>>;
}): boolean {
  const migration = input.queryMigration ?? null;
  return (
    migration !== null &&
    migration.version >= TRIGGER_QUERY_MIGRATION_VERSION &&
    migration.source === triggerConditionSource(input)
  );
}

/**
 * What the silent migration decided for one trigger: adopted, or kept on its old path with a
 * reason. The source it decided on travels with it, so an old condition edited since never
 * runs on a stale statement. ADR-258; spec: specs/trigger-query-migration.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Raised when the converters learn more, so earlier refusals are checked again. */
export const TRIGGER_QUERY_MIGRATION_VERSION = 1 as const;

/** Why a trigger keeps its old path; each is listed in Ops beside the trigger. */
export const TRIGGER_QUERY_MIGRATION_REASONS = [
  /** The trigger states no condition, so it matches every trace. */
  "no_condition",
  /** Both a filter query and a filters document: the paths read them differently. */
  "both_conditions",
  /** A legacy filters field with no equal reading in the filter language. */
  "legacy_field",
  /** A filter field the trace statement cannot answer. */
  "unsupported_field",
  /** A filter the statement compiler refused (an excluded result, a broken filter). */
  "refused_filter",
  /** Span fields: the old path never read spans, the plan does. */
  "span_fields",
  /** Analytics refused the statement. */
  "statement_refused",
  /** A condition only ClickHouse can check. */
  "needs_clickhouse",
  /** The filter the plan derives does not parse to the original. */
  "no_round_trip",
  /** A graph alert, whose series has no value statement yet. */
  "graph_alert",
] as const;
export const triggerQueryMigrationReasonSchema = z.enum(TRIGGER_QUERY_MIGRATION_REASONS);
export type TriggerQueryMigrationReason = z.infer<typeof triggerQueryMigrationReasonSchema>;

const triggerQueryMigrationSchemaDefinition = z
  .object({
    version: z.number().int().positive(),
    status: z.enum(["adopted", "not_adopted"]),
    reason: triggerQueryMigrationReasonSchema.nullable(),
    /** The field a field reason names; null for the others. */
    field: z.string().nullable(),
    /** When the step decided (epoch ms). */
    checkedAt: z.number().int().nonnegative(),
    /** The old condition it decided on, as `triggerConditionSource` writes it. */
    source: z.string(),
  })
  .strict();
export interface TriggerQueryMigrationSchema extends Named<
  typeof triggerQueryMigrationSchemaDefinition
> {}
export const triggerQueryMigrationSchema: TriggerQueryMigrationSchema =
  triggerQueryMigrationSchemaDefinition;
export type TriggerQueryMigration = z.infer<typeof triggerQueryMigrationSchema>;

/** JSON with object keys sorted, so a jsonb round trip writes the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .toSorted(([left], [right]) => Number(left > right) - Number(left < right));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The old condition a migration decision is about, as comparable text. */
export function triggerConditionSource(input: {
  filterQuery: string | null;
  filters: Readonly<Record<string, unknown>>;
}): string {
  return stableJson({ filterQuery: input.filterQuery, filters: input.filters });
}

/**
 * Whether a migrated statement still speaks for the trigger: true for a statement an author
 * wrote, false once the old condition it was proven from has changed.
 */
export function triggerQueryIsCurrent(input: {
  filterQuery: string | null;
  filters: Readonly<Record<string, unknown>>;
  queryMigration?: TriggerQueryMigration | null;
}): boolean {
  const migration = input.queryMigration ?? null;
  if (migration === null || migration.status !== "adopted") return true;
  return migration.source === triggerConditionSource(input);
}

/**
 * The upgrade's move of online evaluations onto queries: which preconditions map to a query that
 * judges exactly the same traces, the statement it writes, and what the move reports. Ids, types
 * and reasons only, never names (ADR-202).
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import {
  evaluatorEngineMoveItemSchema,
  evaluatorRunsQueryEngine,
  evaluatorRunsTopicClustering,
  QUERY_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { Monitor } from "./monitor.ts";

/**
 * The statement the editor prints for "every trace" with no variables: its plan streams, has no
 * condition and keeps the monitor's own mappings, so it judges what empty preconditions judge.
 */
export const MONITOR_MOVED_QUERY = "SELECT TraceId\nFROM traces";

/**
 * Why a monitor keeps running on its preconditions. A text rule compares ignoring case where the
 * trace filter language compares exactly; a regex has no filter form; `{}` and rule objects the
 * runtime cannot parse judge no trace today, so a query that matches would start judging.
 */
export const MONITOR_QUERY_MOVE_LEFT_REASONS = [
  "case_insensitive_match",
  "regex_match",
  "field_without_query_form",
  "preconditions_unreadable",
  "conversation_runtime_differs",
  "not_trace_level",
  "not_online",
  "runs_query_engine",
  "query_settings_present",
] as const;
export const monitorQueryMoveLeftReasonSchema = z.enum(MONITOR_QUERY_MOVE_LEFT_REASONS);
export type MonitorQueryMoveLeftReason = z.infer<typeof monitorQueryMoveLeftReasonSchema>;

/** Why a monitor the move would map was not written on this pass. */
export const MONITOR_QUERY_MOVE_HELD_REASONS = [
  "editor_flag_off",
  "editor_flag_unreadable",
  "changed_during_move",
] as const;
export type MonitorQueryMoveHeldReason = (typeof MONITOR_QUERY_MOVE_HELD_REASONS)[number];

export type MonitorMovedQuery =
  | Readonly<{ kind: "mapped"; query: string }>
  | Readonly<{ kind: "left"; reason: MonitorQueryMoveLeftReason }>;

/** The rule shape the evaluation runtime parses; anything else fails every trace there. */
const runtimePreconditionSchema = z.object({
  field: z.string().min(1),
  rule: z.enum(["contains", "not_contains", "matches_regex", "is"]),
  value: z.string().min(1).max(500),
  key: z.string().optional(),
  subkey: z.string().optional(),
});

/** Precondition fields the trace filter language has a field or attribute for. */
const FIELDS_WITH_QUERY_FORM: ReadonlySet<string> = new Set([
  "traces.origin",
  "metadata.user_id",
  "metadata.thread_id",
  "metadata.customer_id",
  "metadata.labels",
  "metadata.prompt_ids",
  "metadata.value",
  "spans.model",
  "topics.topics",
  "topics.subtopics",
]);

/** Why a non-empty precondition list has no exact query, read from its first condition. */
function leftReasonOf(first: unknown): MonitorQueryMoveLeftReason {
  const parsed = runtimePreconditionSchema.safeParse(first);
  if (!parsed.success) return "preconditions_unreadable";
  if (parsed.data.rule === "matches_regex") return "regex_match";
  return FIELDS_WITH_QUERY_FORM.has(parsed.data.field)
    ? "case_insensitive_match"
    : "field_without_query_form";
}

/**
 * The query a monitor's preconditions move to, or why they stay. Only a trace-level online
 * evaluation whose preconditions hold for every trace (none, or an empty list) maps.
 */
export function movedQueryOf(
  monitor: Readonly<{ level: string; executionMode: string; preconditions: unknown }>,
): MonitorMovedQuery {
  if (monitor.executionMode !== "ON_MESSAGE") return { kind: "left", reason: "not_online" };
  if (monitor.level === "thread" || monitor.level === "conversation") {
    return { kind: "left", reason: "conversation_runtime_differs" };
  }
  if (monitor.level !== "trace") return { kind: "left", reason: "not_trace_level" };
  const { preconditions } = monitor;
  if (preconditions === null || preconditions === undefined) {
    return { kind: "mapped", query: MONITOR_MOVED_QUERY };
  }
  if (!Array.isArray(preconditions)) return { kind: "left", reason: "preconditions_unreadable" };
  if (preconditions.length === 0) return { kind: "mapped", query: MONITOR_MOVED_QUERY };
  return { kind: "left", reason: leftReasonOf(preconditions[0]) };
}

/**
 * One stored monitor row as a dump of the Monitor table holds it, with the evaluator version it
 * runs when known. Extra columns are ignored, so a raw JSON export parses as is.
 */
const monitorMoveRowSchemaDefinition = z.object({
  level: z.string(),
  executionMode: z.string(),
  preconditions: z.unknown(),
  checkType: z.string(),
  query: z.string().nullish(),
  dailyCapUsd: z.number().nullish(),
  endRule: z.unknown().nullish(),
  schedule: z.unknown().nullish(),
  evaluator: z
    .object({ type: z.string(), config: z.unknown(), workflowId: z.string().nullish() })
    .nullish(),
});
export interface MonitorMoveRowSchema extends Named<typeof monitorMoveRowSchemaDefinition> {}
export const monitorMoveRowSchema: MonitorMoveRowSchema = monitorMoveRowSchemaDefinition;
export type MonitorMoveRow = z.infer<typeof monitorMoveRowSchema>;

export type MonitorMoveDecision =
  | Readonly<{ outcome: "already_has_query"; reason: null; statement: null }>
  | Readonly<{ outcome: "mapped"; reason: null; statement: string }>
  | Readonly<{ outcome: "left"; reason: MonitorQueryMoveLeftReason; statement: null }>;

/**
 * What the move does to one monitor's query, from the row alone: keep the query it has, write
 * the statement that judges the same traces, or leave it on its preconditions with a reason.
 * Pure, so a script can dry-run it over a dump; the upgrade step reads the same answer.
 */
export function classifyMonitorMove(row: MonitorMoveRow): MonitorMoveDecision {
  if (row.query) return { outcome: "already_has_query", reason: null, statement: null };
  const left = (reason: MonitorQueryMoveLeftReason) =>
    ({ outcome: "left", reason, statement: null }) as const;
  const moved = movedQueryOf(row);
  if (moved.kind === "left") return left(moved.reason);
  if ([row.dailyCapUsd, row.endRule, row.schedule].some((value) => value != null)) {
    return left("query_settings_present");
  }
  const evaluator = row.evaluator ?? undefined;
  const readsQuery =
    row.checkType === QUERY_EVALUATOR_TYPE ||
    (evaluator !== undefined &&
      (evaluatorRunsQueryEngine(evaluator) || evaluatorRunsTopicClustering(evaluator)));
  if (readsQuery) return left("runs_query_engine");
  return { outcome: "mapped", reason: null, statement: moved.query };
}

/**
 * Whether a monitor's query is the move's mapping of its own preconditions, with no daily cap,
 * end rule or schedule, so the preconditions judge exactly what the query does. It runs on its
 * preconditions while release_online_evaluations_editor is off, and never waits for the editor.
 */
export function queryRunsAsPreconditions(
  monitor: Pick<Monitor, "level" | "executionMode" | "preconditions"> &
    Partial<Pick<Monitor, "query" | "dailyCapUsd" | "endRule" | "schedule">>,
): boolean {
  if (!monitor.query) return false;
  if ([monitor.dailyCapUsd, monitor.endRule, monitor.schedule].some((value) => value != null)) {
    return false;
  }
  const moved = movedQueryOf(monitor);
  return moved.kind === "mapped" && moved.query === monitor.query;
}

const monitorMoveQuerySchema = z
  .object({
    outcome: z.enum(["mapped", "already_has_query", "left", "held"]),
    reason: z.string().nullable(),
    /** The statement written, or the one a dry run or a held project would write. */
    statement: z.string().nullable(),
  })
  .strict();

const monitorMoveItemSchemaDefinition = z
  .object({
    projectId: z.string(),
    monitorId: z.string(),
    level: z.string(),
    executionMode: z.string(),
    enabled: z.boolean(),
    evaluatorId: z.string().nullable(),
    checkTypeBefore: z.string(),
    checkTypeAfter: z.string(),
    engine: evaluatorEngineMoveItemSchema.nullable(),
    engineReason: z.enum(["no_evaluator_row"]).nullable(),
    query: monitorMoveQuerySchema,
  })
  .strict();
export interface MonitorMoveItemSchema extends Named<typeof monitorMoveItemSchemaDefinition> {}
export const monitorMoveItemSchema: MonitorMoveItemSchema = monitorMoveItemSchemaDefinition;
export type MonitorMoveItem = z.infer<typeof monitorMoveItemSchema>;

const monitorMoveReportSchemaDefinition = z
  .object({
    held: z
      .array(
        z
          .object({
            projectId: z.string(),
            reason: z.enum(["editor_flag_off", "editor_flag_unreadable"]),
          })
          .strict(),
      )
      .readonly(),
    items: z.array(monitorMoveItemSchema).readonly(),
    dryRun: z.boolean(),
  })
  .strict();
export interface MonitorMoveReportSchema extends Named<typeof monitorMoveReportSchemaDefinition> {}
export const monitorMoveReportSchema: MonitorMoveReportSchema = monitorMoveReportSchemaDefinition;
export type MonitorMoveReport = z.infer<typeof monitorMoveReportSchema>;

export type MonitorMoveInput = Readonly<{ organizationId: string; dryRun: boolean }>;

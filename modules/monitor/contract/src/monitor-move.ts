/**
 * The upgrade's move of online evaluations onto queries: the statement each level moves to, which
 * monitors stay on their preconditions, and what the move reports. Ids, types and reasons only,
 * never names (ADR-202).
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

import { monitorEndRuleSchema, type MonitorEndRule } from "./monitor-query.ts";
import type { Monitor } from "./monitor.ts";

/**
 * The statement the editor prints for "every trace" with no variables: its plan streams, has no
 * condition and keeps the monitor's own mappings. The preconditions still decide after it matches.
 */
export const MONITOR_MOVED_QUERY = "SELECT TraceId\nFROM traces";

/**
 * The statement the editor prints for "every conversation" with no variables: its plan judges each
 * conversation end with the monitor's own mappings, the preconditions on the end trace.
 */
export const MONITOR_MOVED_CONVERSATION_QUERY =
  "SELECT TraceId,\n  ConversationId\nFROM conversations";

/**
 * Why a monitor keeps running on its preconditions. Rule objects the runtime cannot parse (`{}`
 * included) judge no trace today; a conversation without an idle timeout is judged on every
 * trace, and one the end rule cannot hold in whole minutes up to 7 days has no exact end.
 */
export const MONITOR_QUERY_MOVE_LEFT_REASONS = [
  "preconditions_unreadable",
  "conversation_idle_timeout_missing",
  "conversation_idle_timeout_unsupported",
  "not_trace_level",
  "not_online",
  "runs_query_engine",
  "query_settings_present",
] as const;
export const monitorQueryMoveLeftReasonSchema = z.enum(MONITOR_QUERY_MOVE_LEFT_REASONS);
export type MonitorQueryMoveLeftReason = z.infer<typeof monitorQueryMoveLeftReasonSchema>;

/**
 * What a moved conversation-level monitor judges differently from the thread path (ADR-274): a
 * sample below 1 keeps other conversations, a late end is lost, and the end fires at the latest
 * trace by time. `query_only_marked`: a row with its own query is now query-only.
 */
export const MONITOR_QUERY_MOVE_NOTES = [
  "conversation_sample_subset",
  "conversation_late_end",
  "conversation_end_by_time",
  "query_only_marked",
  // Paid PII detection, off until someone switches it on, or left on: accepted, free or run here.
  "pii_switched_off",
  "pii_left_on",
  // Why a self-hosted server had it switched off, beside pii_switched_off.
  "pii_licence_missing",
  "pii_model_missing",
] as const;
export const monitorQueryMoveNoteSchema = z.enum(MONITOR_QUERY_MOVE_NOTES);
export type MonitorQueryMoveNote = z.infer<typeof monitorQueryMoveNoteSchema>;

/** Why a monitor the move would map was not written on this pass. */
export const MONITOR_QUERY_MOVE_HELD_REASONS = [
  "editor_flag_off",
  "editor_flag_unreadable",
  "statement_refused",
  "changed_during_move",
  "pii_terms_unreadable",
] as const;
export type MonitorQueryMoveHeldReason = (typeof MONITOR_QUERY_MOVE_HELD_REASONS)[number];

export type MonitorMovedQuery =
  | Readonly<{ kind: "mapped"; query: string; endRule: MonitorEndRule | null }>
  | Readonly<{ kind: "left"; reason: MonitorQueryMoveLeftReason }>;

/** The rule shape the evaluation runtime parses; anything else fails every trace there. */
const runtimePreconditionSchema = z.object({
  field: z.string().min(1),
  rule: z.enum(["contains", "not_contains", "matches_regex", "is"]),
  value: z.string().min(1).max(500),
  key: z.string().optional(),
  subkey: z.string().optional(),
});

const runtimePreconditionsSchema = z.array(runtimePreconditionSchema);

/** Whether the runtime reads the preconditions: none, or a list of rules it parses. */
function readsPreconditions(preconditions: unknown): boolean {
  if (preconditions === null || preconditions === undefined) return true;
  return runtimePreconditionsSchema.validate(preconditions);
}

/** The quiet-minutes end the thread path's idle timeout (in seconds) becomes, or why none. */
function idleEndRuleOf(
  threadIdleTimeout: number | null | undefined,
): MonitorEndRule | MonitorQueryMoveLeftReason {
  if (!threadIdleTimeout) return "conversation_idle_timeout_missing";
  const endRule = monitorEndRuleSchema.safeParse({
    onEndedAttribute: false,
    alsoEndsWhen: null,
    quietMinutes: threadIdleTimeout / 60,
  });
  return endRule.success ? endRule.data : "conversation_idle_timeout_unsupported";
}

/**
 * The query a monitor moves to, or why it stays. Readable preconditions never block a move: the
 * runtime applies them after the query matches, on the trace the old path reads (the trace, or
 * the conversation's end trace), so the query only has to reach what the old path reached.
 */
export function movedQueryOf(
  monitor: Readonly<{
    level: string;
    executionMode: string;
    preconditions: unknown;
    threadIdleTimeout?: number | null | undefined;
  }>,
): MonitorMovedQuery {
  if (monitor.executionMode !== "ON_MESSAGE") return { kind: "left", reason: "not_online" };
  if (!readsPreconditions(monitor.preconditions)) {
    return { kind: "left", reason: "preconditions_unreadable" };
  }
  if (monitor.level === "trace") {
    return { kind: "mapped", query: MONITOR_MOVED_QUERY, endRule: null };
  }
  if (monitor.level !== "thread" && monitor.level !== "conversation") {
    return { kind: "left", reason: "not_trace_level" };
  }
  const endRule = idleEndRuleOf(monitor.threadIdleTimeout);
  if (typeof endRule === "string") return { kind: "left", reason: endRule };
  return { kind: "mapped", query: MONITOR_MOVED_CONVERSATION_QUERY, endRule };
}

/** What a moved monitor at this level judges differently from the path it left. */
export function monitorMoveNotesOf(
  monitor: Readonly<{ level: string; sample?: number | null | undefined }>,
): MonitorQueryMoveNote[] {
  if (monitor.level !== "thread" && monitor.level !== "conversation") return [];
  const sampled = (monitor.sample ?? 1) < 1 ? (["conversation_sample_subset"] as const) : [];
  return [...sampled, "conversation_late_end", "conversation_end_by_time"];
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
  threadIdleTimeout: z.number().nullish(),
  sample: z.number().nullish(),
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
  | Readonly<{ outcome: "already_has_query"; reason: null; statement: null; notes: readonly [] }>
  | Readonly<{
      outcome: "mapped";
      reason: null;
      statement: string;
      endRule: MonitorEndRule | null;
      notes: readonly MonitorQueryMoveNote[];
    }>
  | Readonly<{
      outcome: "left";
      reason: MonitorQueryMoveLeftReason;
      statement: null;
      notes: readonly [];
    }>;

/**
 * What the move does to one monitor's query, from the row alone: keep the query it has, write
 * the statement (and end rule) its level maps to, or leave it on its preconditions with a reason.
 * Pure, so a script can dry-run it over a dump; the upgrade step reads the same answer.
 */
export function classifyMonitorMove(row: MonitorMoveRow): MonitorMoveDecision {
  if (row.query) {
    return { outcome: "already_has_query", reason: null, statement: null, notes: [] };
  }
  const left = (reason: MonitorQueryMoveLeftReason) =>
    ({ outcome: "left", reason, statement: null, notes: [] }) as const;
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
  return {
    outcome: "mapped",
    reason: null,
    statement: moved.query,
    endRule: moved.endRule,
    notes: monitorMoveNotesOf(row),
  };
}

/** Whether two stored end rules end a conversation the same way. */
export function sameMonitorEndRule(
  left: MonitorEndRule | null | undefined,
  right: MonitorEndRule | null | undefined,
): boolean {
  if (!left || !right) return !left && !right;
  return (
    left.onEndedAttribute === right.onEndedAttribute &&
    left.alsoEndsWhen === right.alsoEndsWhen &&
    left.quietMinutes === right.quietMinutes
  );
}

/**
 * A precondition no trace meets on any release from 3.18.1: `traces.error` reads only "true" or
 * "false". An evaluation whose query the old path cannot judge stores it, so that path judges
 * nothing; the query path drops it (ADR-274 decision 6).
 */
export const QUERY_ONLY_PRECONDITION = Object.freeze({
  field: "traces.error",
  rule: "is",
  value: "query_only",
});

/** The fields that decide whether a monitor's query is the move's mapping of it. */
export type MonitorQueryFields = Pick<Monitor, "level" | "executionMode" | "preconditions"> &
  Partial<Pick<Monitor, "query" | "dailyCapUsd" | "endRule" | "schedule" | "threadIdleTimeout">>;

function isQueryOnlyPrecondition(condition: unknown): boolean {
  if (condition === null || typeof condition !== "object") return false;
  const { field, rule, value } = condition as Record<string, unknown>;
  return (
    field === QUERY_ONLY_PRECONDITION.field &&
    rule === QUERY_ONLY_PRECONDITION.rule &&
    value === QUERY_ONLY_PRECONDITION.value
  );
}

/** Whether stored preconditions hold the query-only mark, so the old path judges nothing. */
export function holdsQueryOnlyPrecondition(preconditions: unknown): boolean {
  return Array.isArray(preconditions) && preconditions.some(isQueryOnlyPrecondition);
}

/** The preconditions a reader or the query path sees: without the query-only mark. */
export function withoutQueryOnlyPrecondition<T>(preconditions: T): T {
  if (!Array.isArray(preconditions)) return preconditions;
  return preconditions.filter((condition) => !isQueryOnlyPrecondition(condition)) as T;
}

/**
 * The preconditions a write stores: the query-only mark added when the monitor has a query that
 * is not the move's mapping of its own preconditions, so the old path judges nothing for it.
 */
export function preconditionsToStore(monitor: MonitorQueryFields): unknown {
  const preconditions = withoutQueryOnlyPrecondition(monitor.preconditions);
  if (!monitor.query || !Array.isArray(preconditions)) return preconditions;
  if (queryRunsAsPreconditions({ ...monitor, preconditions })) return preconditions;
  return [...preconditions, { ...QUERY_ONLY_PRECONDITION }];
}

/**
 * Whether the move marks a row query-only: it has its own query, not the move's mapping, and empty
 * preconditions without the mark, as the editor saved them before writes added it (ADR-274).
 */
export function needsQueryOnlyMark(monitor: MonitorQueryFields): boolean {
  const { preconditions } = monitor;
  const empty =
    preconditions == null || (Array.isArray(preconditions) && preconditions.length === 0);
  return empty && Boolean(monitor.query) && !queryRunsAsPreconditions(monitor);
}

/**
 * Whether a monitor's query and end rule are the move's mapping of its own level, preconditions
 * and idle timeout, with no daily cap or schedule, so the old path judges what it does. It runs on
 * its preconditions while release_online_evaluations_editor is off, and never waits for the editor.
 */
export function queryRunsAsPreconditions(monitor: MonitorQueryFields): boolean {
  if (!monitor.query) return false;
  if ([monitor.dailyCapUsd, monitor.schedule].some((value) => value != null)) return false;
  const moved = movedQueryOf({
    ...monitor,
    preconditions: withoutQueryOnlyPrecondition(monitor.preconditions),
  });
  return (
    moved.kind === "mapped" &&
    moved.query === monitor.query &&
    sameMonitorEndRule(moved.endRule, monitor.endRule)
  );
}

const monitorMoveQuerySchema = z
  .object({
    outcome: z.enum(["mapped", "already_has_query", "left", "held"]),
    reason: z.string().nullable(),
    /** The statement written, or the one a dry run or a held project would write. */
    statement: z.string().nullable(),
    /** What a moved conversation-level monitor judges differently, or the query-only mark. */
    notes: z.array(monitorQueryMoveNoteSchema).readonly(),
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
    /** The evaluator-level move, shared by every monitor on the evaluator. */
    engine: evaluatorEngineMoveItemSchema.nullable(),
    engineReason: z.enum(["no_evaluator_row"]).nullable(),
    /**
     * The evaluator version this monitor runs (its label's, else the latest) after the pass, or
     * now on a dry run. A label left on an older version shows here; null without a row.
     */
    runsVersion: z.number().int().nullable(),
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

import type { LangWatchQLStatementSaver } from "@langwatch/analytics-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { NotificationCadence } from "./cadences.ts";
import type { TriggerQueryDescription } from "./follow-up-actions.ts";
import type { TriggerMatchPlan } from "./trigger-match-plan.ts";
import type { TriggerQueryMigration } from "./trigger-query-migration.ts";
import type { AlertType, TriggerAction, TriggerKind, TriggerTemplate } from "./trigger.ts";
export type TriggerSummary = {
  id: string;
  projectId: string;
  name: string;
  action: TriggerAction;
  triggerKind: TriggerKind;
  actionParams: Record<string, unknown>;
  filters: Record<string, unknown>;
  filterQuery: string | null;
  query?: string | null;
  monitorId?: string | null;
  matchPlan?: TriggerMatchPlan | null;
  queryMigration?: TriggerQueryMigration | null;
  alertType: AlertType | null;
  message: string | null;
  customGraphId: string | null;
  notificationCadence: NotificationCadence;
  traceDebounceMs: number;
  templates: TriggerTemplate;
  /** Who last saved it; see `triggerSchema`. */
  savedById?: string | null;
};
const reportScheduleStatusSchemaDefinition = z.object({
  triggerId: z.string(),
  nextRunAt: z.date().nullable(),
  lastRunAt: z.date().nullable(),
  active: z.boolean(),
});
export interface ReportScheduleStatusSchema extends Named<
  typeof reportScheduleStatusSchemaDefinition
> {}
export const reportScheduleStatusSchema: ReportScheduleStatusSchema =
  reportScheduleStatusSchemaDefinition;
export type ReportSchedule = z.infer<typeof reportScheduleStatusSchema>;

/** A run (scheduled or run-now) whose dispatch is neither sent nor finally failed. */
const reportRunInFlightSchemaDefinition = z.object({
  requestId: z.string(),
  slot: z.date(),
  since: z.date(),
});
export interface ReportRunInFlightSchema extends Named<typeof reportRunInFlightSchemaDefinition> {}
export const reportRunInFlightSchema: ReportRunInFlightSchema = reportRunInFlightSchemaDefinition;
export type ReportRunInFlight = z.infer<typeof reportRunInFlightSchema>;

/** One report's schedule as the operator scheduler lists it, across projects. */
const operatorReportScheduleSchemaDefinition = z.object({
  ...reportScheduleStatusSchema.shape,
  projectId: z.string(),
  cron: z.string(),
  timezone: z.string(),
  running: reportRunInFlightSchema.nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});
export interface OperatorReportScheduleSchema extends Named<
  typeof operatorReportScheduleSchemaDefinition
> {}
export const operatorReportScheduleSchema: OperatorReportScheduleSchema =
  operatorReportScheduleSchemaDefinition;
export type OperatorReportSchedule = z.infer<typeof operatorReportScheduleSchema>;

const triggerFireStatsSchemaDefinition = z.object({
  triggerId: z.string(),
  lastFiredAt: z.date().nullable(),
  recentFireCount: z.number(),
  currentlyFiring: z.boolean(),
});
export interface TriggerFireStatsSchema extends Named<typeof triggerFireStatsSchemaDefinition> {}
export const triggerFireStatsSchema: TriggerFireStatsSchema = triggerFireStatsSchemaDefinition;
export type TriggerFireStats = z.infer<typeof triggerFireStatsSchema>;

const triggerFireRowSchemaDefinition = z.object({
  id: z.string(),
  triggerId: z.string(),
  customGraphId: z.string().nullable(),
  createdAt: z.date(),
  resolvedAt: z.date().nullable(),
});
export interface TriggerFireRowSchema extends Named<typeof triggerFireRowSchemaDefinition> {}
export const triggerFireRowSchema: TriggerFireRowSchema = triggerFireRowSchemaDefinition;
export type TriggerFire = z.infer<typeof triggerFireRowSchema>;

export type AutomationFireStats = {
  triggerId: string;
  lastFiredAt: TriggerFireStats["lastFiredAt"];
  recentFireCount: number;
};

/** Traces one preview lists. */
export const TRIGGER_MATCH_PREVIEW_LIMIT = 5;

/**
 * Why a query lists no traces: it reads one value, does not output `TraceId`, or is refused as a
 * trigger query.
 */
const triggerMatchPreviewGapSchema = z.enum(["value", "trace_id", "invalid"]);
export type TriggerMatchPreviewGap = z.infer<typeof triggerMatchPreviewGapSchema>;

/**
 * What an unsaved trigger query matched recently, as trace ids alone: the reader's own traces list
 * supplies the text, so its visibility rules hold. Spec: specs/trigger-match-preview.feature.
 */
const triggerMatchPreviewSchemaDefinition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    /** The time read, in epoch milliseconds. */
    window: z.object({ from: z.number(), to: z.number() }),
    traceIds: z.array(z.string()).max(TRIGGER_MATCH_PREVIEW_LIMIT),
    hasMore: z.boolean(),
    /** Whether the project's content setting hides input and output from every message. */
    hidesText: z.boolean(),
  }),
  z.object({ status: z.literal("unavailable"), reason: triggerMatchPreviewGapSchema }),
]);
export interface TriggerMatchPreviewSchema extends Named<
  typeof triggerMatchPreviewSchemaDefinition
> {}
export const triggerMatchPreviewSchema: TriggerMatchPreviewSchema =
  triggerMatchPreviewSchemaDefinition;
export type TriggerMatchPreview = z.infer<typeof triggerMatchPreviewSchema>;

/** A query to check, and the API key it is read as. */
export type TriggerQueryCheckRequest = Readonly<{
  projectId: string;
  query: string;
  /** The online evaluation it follows up on, if any. */
  monitorId: string | null;
  by: Extract<LangWatchQLStatementSaver, { credential: unknown }>;
}>;

/** A query checked over an API key: why a save would refuse it, or what it recently matched. */
export type TriggerQueryCheck =
  | Extract<TriggerQueryDescription, { valid: false }>
  | (Extract<TriggerQueryDescription, { valid: true }> & {
      /** The key may lack a permission the read needs, though a save accepts the query. */
      matches: TriggerMatchPreview | Readonly<{ status: "unavailable"; reason: "permission" }>;
    });

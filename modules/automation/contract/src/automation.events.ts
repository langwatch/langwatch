import type { Named } from "@langwatch/module";
import { z } from "zod";

import { NOTIFICATION_CADENCES } from "./cadences.ts";
import { triggerActionSchema } from "./trigger.ts";

export const RECORD_TRIGGER_MATCH_COMMAND_TYPE = "lw.automation.trigger.record_match" as const;
export const TRIGGER_MATCH_RECORDED_EVENT_TYPE = "lw.automation.trigger.match_recorded" as const;

/**
 * Bound for coalescing hot-trigger match commands into one event-log write.
 * The event contains identity and policy only; trace content stays outside
 * the durable automation event.
 */
export const TRIGGER_MATCH_COALESCE_MAX_BATCH = 200;

export const triggerActionClassSchema = z.enum(["notify", "persist"]);
export type TriggerActionClass = z.infer<typeof triggerActionClassSchema>;

const triggerMatchRecordedEventDataSchemaDefinition = z.object({
  triggerId: z.string().min(1),
  traceId: z.string().min(1),
  action: triggerActionSchema,
  actionClass: triggerActionClassSchema,
  traceDebounceMs: z.number().int().nonnegative(),
  notificationCadence: z.enum(NOTIFICATION_CADENCES),
  /** Set when the micro-batch's ClickHouse pass matched the trace: settlement confirms no more. */
  confirmedBy: z.literal("microbatch").optional(),
  /** Digest of the trigger query the match was checked against; dispatch rechecks on a change. */
  checkedQuery: z.string().min(1).optional(),
});
export interface TriggerMatchRecordedEventDataSchema extends Named<
  typeof triggerMatchRecordedEventDataSchemaDefinition
> {}
export const triggerMatchRecordedEventDataSchema: TriggerMatchRecordedEventDataSchema =
  triggerMatchRecordedEventDataSchemaDefinition;

export type TriggerMatchRecordedEventData = z.infer<typeof triggerMatchRecordedEventDataSchema>;

/**
 * Automation's erasure facts (ADR-217): it erases its sent-alert records of traces deleted
 * forever and records this fact on its own pipeline; trace folds it as the owner's progress.
 */
export const AUTOMATION_TRACE_ERASURE_PIPELINE_NAME = "automation_trace_erasure" as const;
export const AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE = "automation_trace_erasure" as const;
export const AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE = "lw.automation.trace_rows_erased" as const;
export const AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.automation.trace_rows_erase_failed" as const;
export const AUTOMATION_TRACE_ERASURE_EVENT_VERSION = "2026-12-02" as const;

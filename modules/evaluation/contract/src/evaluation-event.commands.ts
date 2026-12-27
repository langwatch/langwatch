import type { Named } from "@langwatch/module";
import { z } from "zod";

import { evaluationOriginSchema } from "./evaluation.ts";

/**
 * Command data for executing a single evaluation.
 * Sent by the evaluationTrigger subscriber — one per monitor.
 * Does preconditions, sampling, execution, ES write, and emits events.
 */
const executeEvaluationCommandDataSchemaDefinition = z.object({
  tenantId: z.string(),
  traceId: z.string(),
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  isGuardrail: z.boolean().optional(),
  occurredAt: z.number(),
  // The evaluated trace's last span end: the reported event's business time; absent, occurredAt
  spanEndedAt: z.number().optional(),
  // Thread debouncing: when > 0, traces in the same thread share one dedup key
  threadIdleTimeout: z.number().optional(),
  // Trace metadata passed from evaluationTrigger subscriber
  threadId: z.string().optional(),
  userId: z.string().optional(),
  customerId: z.string().optional(),
  labels: z.array(z.string()).optional(),
  // Precondition fields added for expanded filtering
  origin: z.string().optional(),
  hasError: z.boolean().optional(),
  promptIds: z.array(z.string()).optional(),
  // Additional fields for expanded precondition matching
  topicId: z.string().optional(),
  subTopicId: z.string().optional(),
  customMetadata: z.record(z.string(), z.string()).optional(),
  spanTypes: z.array(z.string()).optional(),
  spanModels: z.array(z.string()).optional(),
  computedInput: z.string().nullable().optional(),
  computedOutput: z.string().nullable().optional(),
  // Which attempt this is, from 1; a retry after the evaluator service was not up sends the next
  attempt: z.number().int().positive().optional(),
  // When attempt 1 failed, which the retry window counts from; absent on a first attempt and on a
  // retry queued before retries named it
  firstAttemptAt: z.number().int().optional(),
  // Sent by the one-minute micro-batch for a trace its statement matched (ADR-246)
  microbatch: z
    .object({
      // The statement's selections for the trace; null when the plan selects no variable
      variables: z.record(z.string(), z.unknown()).nullable(),
      // The selections passed the size a command carries, so none were sent
      isOversized: z.boolean().optional(),
      // The evaluator version the monitor ran when it matched; null with no evaluator, absent
      // on a match queued before matches named one, which judges the current version
      evaluator: z
        .object({ id: z.string(), version: z.number().int().positive().nullable() })
        .nullable()
        .optional(),
      // The monitor's settings when it matched; absent on a match queued before they were sent
      parameters: z.json().optional(),
    })
    .optional(),
  // A conversation-level run (ADR-260): an arrival the end check reads, or the conversation's end
  conversation: z.object({ stage: z.enum(["arrival", "ended"]) }).optional(),
  // A batch-level run (ADR-261): the window its item was matched in
  batch: z
    .object({
      periodStartMs: z.number().int(),
      periodEndMs: z.number().int(),
      // A topic clustering window's answer for this item (ADR-262): its topic, or why it has none
      topic: z
        .discriminatedUnion("kind", [
          z.object({
            kind: z.literal("topic"),
            name: z.string().nullable(),
            costUsd: z.number().nonnegative().nullable(),
          }),
          z.object({ kind: z.literal("no_text") }),
          z.object({
            kind: z.literal("too_few_texts"),
            count: z.number().int().nonnegative(),
            minimum: z.number().int().positive(),
          }),
        ])
        .optional(),
    })
    .optional(),
  // Sent by a backfill over stored traces (ADR-277): its row, and the monitor it was read at
  backfill: z.object({ id: z.string().min(1), monitorRevision: z.number().int() }).optional(),
  // The result this run reads, when its monitor runs after another evaluation's (ADR-254)
  dependency: z
    .object({
      evaluatorId: z.string(),
      evaluationId: z.string(),
      // How the upstream run ended; absent reads as processed
      status: z.enum(["processed", "error", "skipped"]).optional(),
      label: z.string().nullable().optional(),
      passed: z.boolean().nullable().optional(),
      score: z.number().nullable().optional(),
      details: z.string().nullable().optional(),
    })
    .optional(),
  // The monitor was created by the system, not a member, so its result is not billed (ADR-266)
  systemCreated: z.boolean().optional(),
});
export interface ExecuteEvaluationCommandDataSchema extends Named<
  typeof executeEvaluationCommandDataSchemaDefinition
> {}
export const executeEvaluationCommandDataSchema: ExecuteEvaluationCommandDataSchema =
  executeEvaluationCommandDataSchemaDefinition;

export type ExecuteEvaluationCommandData = z.infer<typeof executeEvaluationCommandDataSchema>;

/**
 * Base evaluation data shared across commands.
 */
const baseEvaluationSchema = z.object({
  tenantId: z.string(),
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().optional(),
  isGuardrail: z.boolean().optional(),
  occurredAt: z.number(),
});

/**
 * Command data for starting an evaluation.
 * Emitted when evaluation execution begins (API handler path).
 */
export const startEvaluationCommandDataSchema = baseEvaluationSchema;

export type StartEvaluationCommandData = z.infer<typeof startEvaluationCommandDataSchema>;

/**
 * Command data for completing an evaluation.
 * Emitted when evaluation execution finishes (API handler path).
 */
const completeEvaluationCommandDataSchemaDefinition = z.object({
  tenantId: z.string(),
  evaluationId: z.string(),
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().nullable().optional(),
  passed: z.boolean().nullable().optional(),
  label: z.string().nullable().optional(),
  details: z.string().nullable().optional(),
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable().optional(),
  errorDetails: z.string().nullable().optional(),
  costId: z.string().nullable().optional(),
  occurredAt: z.number(),
});
export interface CompleteEvaluationCommandDataSchema extends Named<
  typeof completeEvaluationCommandDataSchemaDefinition
> {}
export const completeEvaluationCommandDataSchema: CompleteEvaluationCommandDataSchema =
  completeEvaluationCommandDataSchemaDefinition;

export type CompleteEvaluationCommandData = z.infer<typeof completeEvaluationCommandDataSchema>;

/**
 * Command data for reporting a custom SDK evaluation atomically.
 * Combines start + complete fields so a single command emits both events,
 * avoiding ClickHouse replica lag between two separate commands.
 */
const reportEvaluationCommandDataSchemaDefinition = z.object({
  tenantId: z.string(),
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().optional(),
  isGuardrail: z.boolean().optional(),
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().nullable().optional(),
  passed: z.boolean().nullable().optional(),
  label: z.string().nullable().optional(),
  details: z.string().nullable().optional(),
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable().optional(),
  errorDetails: z.string().nullable().optional(),
  costId: z.string().nullable().optional(),
  /** What the run cost in US dollars, when the sender reported a cost. */
  costUsd: z.number().nonnegative().nullish(),
  /** The evaluator version that judged the run, when the caller resolved one. */
  evaluatorVersion: z.number().int().positive().nullish(),
  /** Why the run happened, when the sender names it; an unknown origin is refused. */
  origin: evaluationOriginSchema.nullish(),
  /** The conversation the evaluated trace belongs to; an older worker drops it. */
  conversationId: z.string().min(1).nullish(),
  /** An error's cause or a skip's code, when the sender knows it; an older worker drops it. */
  reason: z.string().nullish(),
  occurredAt: z.number(),
});
export interface ReportEvaluationCommandDataSchema extends Named<
  typeof reportEvaluationCommandDataSchemaDefinition
> {}
export const reportEvaluationCommandDataSchema: ReportEvaluationCommandDataSchema =
  reportEvaluationCommandDataSchemaDefinition;

export type ReportEvaluationCommandData = z.infer<typeof reportEvaluationCommandDataSchema>;

/** Finished evaluations of old traces, brought in together: nothing reacts to them (ADR-289). */
const importEvaluationsCommandDataSchemaDefinition = z.object({
  tenantId: z.string(),
  batchId: z.string().min(1),
  occurredAt: z.number(),
  evaluations: z.array(reportEvaluationCommandDataSchema).min(1),
});
export interface ImportEvaluationsCommandDataSchema extends Named<
  typeof importEvaluationsCommandDataSchemaDefinition
> {}
export const importEvaluationsCommandDataSchema: ImportEvaluationsCommandDataSchema =
  importEvaluationsCommandDataSchemaDefinition;
export type ImportEvaluationsCommandData = z.infer<typeof importEvaluationsCommandDataSchema>;

/**
 * The reports of one request or span, which share one time. A report of an evaluation reported
 * before it is timed a millisecond later, so the order they were sent in still shows when an
 * earlier one is retried and accepted last (evaluation-run.feature).
 */
export function timedInReportOrder<Report extends { evaluationId: string; occurredAt: number }>({
  reports,
}: {
  reports: readonly Report[];
}): Report[] {
  const lastReportedAt = new Map<string, number>();

  return reports.map((report) => {
    const previous = lastReportedAt.get(report.evaluationId);
    const occurredAt =
      previous === undefined ? report.occurredAt : Math.max(report.occurredAt, previous + 1);
    lastReportedAt.set(report.evaluationId, occurredAt);

    return { ...report, occurredAt };
  });
}

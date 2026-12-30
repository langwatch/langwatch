import type { Named } from "@langwatch/module";
import {
  runActorSchema,
  runEvaluatorsSchema,
  runParameterValuesSchema,
  runSecretCiphertextSchema,
  simulationQueuedTargetSchema,
} from "@langwatch/scenario-contract";
import { z } from "zod";

import { SUITE_RUN_EVENT_TYPES, SUITE_RUN_EVENT_VERSIONS } from "./suite-run.constants.ts";

const suiteRunEventSchema = z.object({
  id: z.string(),
  aggregateId: z.string(),
  aggregateType: z.string().trim().min(1),
  tenantId: z.string().trim().min(1).brand<"TenantId">(),
  createdAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
  type: z.string().trim().min(1),
  version: z.string().date(),
  data: z.unknown(),
  metadata: z.object({ processingTraceparent: z.string().optional() }).passthrough().optional(),
  idempotencyKey: z.string().optional(),
});

/**
 * One run of a suite run that caps its runs in flight, whole as the scenario owner queues it, so
 * the run can be queued later from the suite run's own events. Secrets are the ciphertext.
 */
const suiteRunQueuedRunSchemaDefinition = z.object({
  projectId: z.string(),
  scenarioId: z.string(),
  scenarioRunId: z.string(),
  batchRunId: z.string(),
  setId: z.string(),
  name: z.string().optional(),
  target: simulationQueuedTargetSchema,
  parameters: runParameterValuesSchema,
  secretParameters: runSecretCiphertextSchema,
  note: z.string().optional(),
  scenarioVersion: z.number().optional(),
  actor: runActorSchema.optional(),
  resolvedModels: z.object({ simulatorModel: z.string(), judgeModel: z.string() }).nullish(),
  targetKey: z.string().optional(),
  targetParameters: runParameterValuesSchema.optional(),
  simulatorModel: z.string().nullish(),
  judgeModel: z.string().nullish(),
  traceQuietPeriodMs: z.number().nullish(),
  traceWaitTimeoutMs: z.number().nullish(),
  evaluators: runEvaluatorsSchema.optional(),
  /** The target declares a teardown hook, so the run holds its slot until its teardown reports. */
  teardown: z.boolean().optional(),
});
export interface SuiteRunQueuedRunSchema extends Named<typeof suiteRunQueuedRunSchemaDefinition> {}
export const suiteRunQueuedRunSchema: SuiteRunQueuedRunSchema = suiteRunQueuedRunSchemaDefinition;
export type SuiteRunQueuedRun = z.infer<typeof suiteRunQueuedRunSchema>;

/**
 * A suite run that caps its runs in flight: at most `maxParallel` at once, queued in `runs` order.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
const suiteRunMaxParallelPlanSchemaDefinition = z.object({
  maxParallel: z.number().int().min(1),
  runs: z.array(suiteRunQueuedRunSchema),
});
export interface SuiteRunMaxParallelPlanSchema extends Named<
  typeof suiteRunMaxParallelPlanSchemaDefinition
> {}
export const suiteRunMaxParallelPlanSchema: SuiteRunMaxParallelPlanSchema =
  suiteRunMaxParallelPlanSchemaDefinition;
export type SuiteRunMaxParallelPlan = z.infer<typeof suiteRunMaxParallelPlanSchema>;

/**
 * SuiteRunStarted event - emitted when a suite run begins.
 */
const suiteRunStartedEventDataSchemaDefinition = z.object({
  batchRunId: z.string(),
  scenarioSetId: z.string(),
  suiteId: z.string(),
  total: z.number(),
  scenarioIds: z.array(z.string()),
  targetIds: z.array(z.string()),
  /** Present when runs in flight are capped: every run in plan order, none queued yet. */
  maxParallelPlan: suiteRunMaxParallelPlanSchema.optional(),
});
export interface SuiteRunStartedEventDataSchema extends Named<
  typeof suiteRunStartedEventDataSchemaDefinition
> {}
export const suiteRunStartedEventDataSchema: SuiteRunStartedEventDataSchema =
  suiteRunStartedEventDataSchemaDefinition;
export type SuiteRunStartedEventData = z.infer<typeof suiteRunStartedEventDataSchema>;

const SuiteRunStartedEventSchemaDefinition = z.object({
  ...suiteRunEventSchema.shape,
  type: z.literal(SUITE_RUN_EVENT_TYPES.STARTED),
  version: z.literal(SUITE_RUN_EVENT_VERSIONS.STARTED),
  data: suiteRunStartedEventDataSchema,
});
export interface SuiteRunStartedEventSchema extends Named<
  typeof SuiteRunStartedEventSchemaDefinition
> {}
export const SuiteRunStartedEventSchema: SuiteRunStartedEventSchema =
  SuiteRunStartedEventSchemaDefinition;
export type SuiteRunStartedEvent = z.infer<typeof SuiteRunStartedEventSchema>;

/**
 * SuiteRunItemStarted event - emitted when an individual item in the suite starts.
 */
const suiteRunItemStartedEventDataSchemaDefinition = z.object({
  batchRunId: z.string(),
  scenarioRunId: z.string(),
  scenarioId: z.string(),
});
export interface SuiteRunItemStartedEventDataSchema extends Named<
  typeof suiteRunItemStartedEventDataSchemaDefinition
> {}
export const suiteRunItemStartedEventDataSchema: SuiteRunItemStartedEventDataSchema =
  suiteRunItemStartedEventDataSchemaDefinition;
export type SuiteRunItemStartedEventData = z.infer<typeof suiteRunItemStartedEventDataSchema>;

const SuiteRunItemStartedEventSchemaDefinition = z.object({
  ...suiteRunEventSchema.shape,
  type: z.literal(SUITE_RUN_EVENT_TYPES.ITEM_STARTED),
  version: z.literal(SUITE_RUN_EVENT_VERSIONS.ITEM_STARTED),
  data: suiteRunItemStartedEventDataSchema,
});
export interface SuiteRunItemStartedEventSchema extends Named<
  typeof SuiteRunItemStartedEventSchemaDefinition
> {}
export const SuiteRunItemStartedEventSchema: SuiteRunItemStartedEventSchema =
  SuiteRunItemStartedEventSchemaDefinition;
export type SuiteRunItemStartedEvent = z.infer<typeof SuiteRunItemStartedEventSchema>;

/**
 * SuiteRunItemCompleted event - emitted when an individual item finishes.
 */
const suiteRunItemCompletedEventDataSchemaDefinition = z.object({
  batchRunId: z.string(),
  scenarioRunId: z.string(),
  scenarioId: z.string(),
  status: z.string(),
  verdict: z.string().optional(),
  durationMs: z.number().optional(),
  reasoning: z.string().optional(),
  error: z.string().optional(),
  /** The suite run closed this run itself, never queueing it, so no hook of it will report. */
  notQueued: z.literal(true).optional(),
});
export interface SuiteRunItemCompletedEventDataSchema extends Named<
  typeof suiteRunItemCompletedEventDataSchemaDefinition
> {}
export const suiteRunItemCompletedEventDataSchema: SuiteRunItemCompletedEventDataSchema =
  suiteRunItemCompletedEventDataSchemaDefinition;
export type SuiteRunItemCompletedEventData = z.infer<typeof suiteRunItemCompletedEventDataSchema>;

const SuiteRunItemCompletedEventSchemaDefinition = z.object({
  ...suiteRunEventSchema.shape,
  type: z.literal(SUITE_RUN_EVENT_TYPES.ITEM_COMPLETED),
  version: z.literal(SUITE_RUN_EVENT_VERSIONS.ITEM_COMPLETED),
  data: suiteRunItemCompletedEventDataSchema,
});
export interface SuiteRunItemCompletedEventSchema extends Named<
  typeof SuiteRunItemCompletedEventSchemaDefinition
> {}
export const SuiteRunItemCompletedEventSchema: SuiteRunItemCompletedEventSchema =
  SuiteRunItemCompletedEventSchemaDefinition;
export type SuiteRunItemCompletedEvent = z.infer<typeof SuiteRunItemCompletedEventSchema>;

/**
 * SuiteRunItemRegraded — emitted when a completed item's verdict changes
 * because an attached evaluator gates it. Carries the before/after verdict
 * so the fold moves counters without per-item state.
 */
const suiteRunItemRegradedEventDataSchemaDefinition = z.object({
  batchRunId: z.string(),
  scenarioRunId: z.string(),
  scenarioId: z.string(),
  previousStatus: z.string(),
  previousVerdict: z.string().optional(),
  status: z.string(),
  verdict: z.string().optional(),
});
export interface SuiteRunItemRegradedEventDataSchema extends Named<
  typeof suiteRunItemRegradedEventDataSchemaDefinition
> {}
export const suiteRunItemRegradedEventDataSchema: SuiteRunItemRegradedEventDataSchema =
  suiteRunItemRegradedEventDataSchemaDefinition;
export type SuiteRunItemRegradedEventData = z.infer<typeof suiteRunItemRegradedEventDataSchema>;

const SuiteRunItemRegradedEventSchemaDefinition = z.object({
  ...suiteRunEventSchema.shape,
  type: z.literal(SUITE_RUN_EVENT_TYPES.ITEM_REGRADED),
  version: z.literal(SUITE_RUN_EVENT_VERSIONS.ITEM_REGRADED),
  data: suiteRunItemRegradedEventDataSchema,
});
export interface SuiteRunItemRegradedEventSchema extends Named<
  typeof SuiteRunItemRegradedEventSchemaDefinition
> {}
export const SuiteRunItemRegradedEventSchema: SuiteRunItemRegradedEventSchema =
  SuiteRunItemRegradedEventSchemaDefinition;
export type SuiteRunItemRegradedEvent = z.infer<typeof SuiteRunItemRegradedEventSchema>;

/**
 * SuiteRunItemTeardownRecorded: an item's teardown hook reported, whatever its outcome. Arrives
 * after the item completed; a suite run with capped runs in flight frees the run's slot only then.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
const suiteRunItemTeardownRecordedEventDataSchemaDefinition = z.object({
  batchRunId: z.string(),
  scenarioRunId: z.string(),
  scenarioId: z.string(),
});
export interface SuiteRunItemTeardownRecordedEventDataSchema extends Named<
  typeof suiteRunItemTeardownRecordedEventDataSchemaDefinition
> {}
export const suiteRunItemTeardownRecordedEventDataSchema: SuiteRunItemTeardownRecordedEventDataSchema =
  suiteRunItemTeardownRecordedEventDataSchemaDefinition;
export type SuiteRunItemTeardownRecordedEventData = z.infer<
  typeof suiteRunItemTeardownRecordedEventDataSchema
>;

const SuiteRunItemTeardownRecordedEventSchemaDefinition = z.object({
  ...suiteRunEventSchema.shape,
  type: z.literal(SUITE_RUN_EVENT_TYPES.ITEM_TEARDOWN_RECORDED),
  version: z.literal(SUITE_RUN_EVENT_VERSIONS.ITEM_TEARDOWN_RECORDED),
  data: suiteRunItemTeardownRecordedEventDataSchema,
});
export interface SuiteRunItemTeardownRecordedEventSchema extends Named<
  typeof SuiteRunItemTeardownRecordedEventSchemaDefinition
> {}
export const SuiteRunItemTeardownRecordedEventSchema: SuiteRunItemTeardownRecordedEventSchema =
  SuiteRunItemTeardownRecordedEventSchemaDefinition;
export type SuiteRunItemTeardownRecordedEvent = z.infer<
  typeof SuiteRunItemTeardownRecordedEventSchema
>;

/**
 * SuiteRunCancelRequested: the suite run was stopped. A suite run capping its runs in flight
 * queues none of the runs it holds back, even when no run was in flight to cancel.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
const suiteRunCancelRequestedEventDataSchemaDefinition = z.object({
  batchRunId: z.string(),
});
export interface SuiteRunCancelRequestedEventDataSchema extends Named<
  typeof suiteRunCancelRequestedEventDataSchemaDefinition
> {}
export const suiteRunCancelRequestedEventDataSchema: SuiteRunCancelRequestedEventDataSchema =
  suiteRunCancelRequestedEventDataSchemaDefinition;
export type SuiteRunCancelRequestedEventData = z.infer<
  typeof suiteRunCancelRequestedEventDataSchema
>;

const SuiteRunCancelRequestedEventSchemaDefinition = z.object({
  ...suiteRunEventSchema.shape,
  type: z.literal(SUITE_RUN_EVENT_TYPES.CANCEL_REQUESTED),
  version: z.literal(SUITE_RUN_EVENT_VERSIONS.CANCEL_REQUESTED),
  data: suiteRunCancelRequestedEventDataSchema,
});
export interface SuiteRunCancelRequestedEventSchema extends Named<
  typeof SuiteRunCancelRequestedEventSchemaDefinition
> {}
export const SuiteRunCancelRequestedEventSchema: SuiteRunCancelRequestedEventSchema =
  SuiteRunCancelRequestedEventSchemaDefinition;
export type SuiteRunCancelRequestedEvent = z.infer<typeof SuiteRunCancelRequestedEventSchema>;

/**
 * Union of all suite run processing event types.
 */
export type SuiteRunProcessingEvent =
  | SuiteRunStartedEvent
  | SuiteRunItemStartedEvent
  | SuiteRunItemCompletedEvent
  | SuiteRunItemRegradedEvent
  | SuiteRunItemTeardownRecordedEvent
  | SuiteRunCancelRequestedEvent;

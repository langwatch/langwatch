import { defineCommand } from "@langwatch/eventing";
import {
  suiteRunCancelRequestedEventDataSchema,
  suiteRunItemCompletedEventDataSchema,
  suiteRunItemRegradedEventDataSchema,
  suiteRunItemStartedEventDataSchema,
  suiteRunItemTeardownRecordedEventDataSchema,
  suiteRunStartedEventDataSchema,
} from "@langwatch/suite-contract";

/**
 * Moves a completed item from what it counted as to what it counts as now,
 * keyed by the idempotency key (the evaluating event) — one change moves
 * counters once; a later change moves them again.
 */
export const RegradeSuiteRunItemCommand = defineCommand({
  commandType: "lw.suite_run.regrade_item",
  eventType: "lw.suite_run.item_regraded",
  eventVersion: "2026-09-03",
  aggregateType: "suite_run",
  schema: suiteRunItemRegradedEventDataSchema,
  aggregateId: (d) => d.batchRunId,
  idempotencyKey: (d) =>
    `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemRegraded:${d.idempotencyKey ?? d.occurredAt}`,
  spanAttributes: (d) => ({
    "payload.batchRun.id": d.batchRunId,
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.status": d.status,
    "payload.previousStatus": d.previousStatus,
  }),
  makeJobId: (d) =>
    `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemRegraded:${d.idempotencyKey ?? d.occurredAt}`,
});

/**
 * All suite-run-processing commands defined from event data schemas.
 */

export const StartSuiteRunCommand = defineCommand({
  commandType: "lw.suite_run.start",
  eventType: "lw.suite_run.started",
  eventVersion: "2026-03-01",
  aggregateType: "suite_run",
  schema: suiteRunStartedEventDataSchema,
  aggregateId: (d) => d.batchRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.batchRunId}:${d.idempotencyKey}`,
  spanAttributes: (d) => ({
    "payload.batchRun.id": d.batchRunId,
    "payload.suite.id": d.suiteId,
    "payload.total": d.total,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.batchRunId}:${d.idempotencyKey}`,
});

export const RecordSuiteRunItemStartedCommand = defineCommand({
  commandType: "lw.suite_run.record_item_started",
  eventType: "lw.suite_run.item_started",
  eventVersion: "2026-03-01",
  aggregateType: "suite_run",
  schema: suiteRunItemStartedEventDataSchema,
  aggregateId: (d) => d.batchRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemStarted`,
  spanAttributes: (d) => ({
    "payload.batchRun.id": d.batchRunId,
    "payload.scenarioRun.id": d.scenarioRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemStarted`,
});

export const CompleteSuiteRunItemCommand = defineCommand({
  commandType: "lw.suite_run.complete_item",
  eventType: "lw.suite_run.item_completed",
  eventVersion: "2026-03-01",
  aggregateType: "suite_run",
  schema: suiteRunItemCompletedEventDataSchema,
  aggregateId: (d) => d.batchRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemCompleted`,
  spanAttributes: (d) => ({
    "payload.batchRun.id": d.batchRunId,
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.status": d.status,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemCompleted`,
});

/** An item's teardown reported; one per item, so a repeated report records nothing twice. */
export const RecordSuiteRunItemTeardownCommand = defineCommand({
  commandType: "lw.suite_run.record_item_teardown",
  eventType: "lw.suite_run.item_teardown_recorded",
  eventVersion: "2026-12-09",
  aggregateType: "suite_run",
  schema: suiteRunItemTeardownRecordedEventDataSchema,
  aggregateId: (d) => d.batchRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemTeardownRecorded`,
  spanAttributes: (d) => ({
    "payload.batchRun.id": d.batchRunId,
    "payload.scenarioRun.id": d.scenarioRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.batchRunId}:${d.scenarioRunId}:itemTeardownRecorded`,
});

/** The suite run was stopped; one per suite run, so a repeated stop records nothing twice. */
export const CancelSuiteRunCommand = defineCommand({
  commandType: "lw.suite_run.cancel",
  eventType: "lw.suite_run.cancel_requested",
  eventVersion: "2026-12-10",
  aggregateType: "suite_run",
  schema: suiteRunCancelRequestedEventDataSchema,
  aggregateId: (d) => d.batchRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.batchRunId}:cancelRequested`,
  spanAttributes: (d) => ({ "payload.batchRun.id": d.batchRunId }),
  makeJobId: (d) => `${d.tenantId}:${d.batchRunId}:cancelRequested`,
});

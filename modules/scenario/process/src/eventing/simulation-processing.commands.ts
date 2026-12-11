import { defineCommand } from "@langwatch/eventing";
import {
  simulationMessageSnapshotEventDataSchema,
  simulationRunAgentInstanceRecordedEventDataSchema,
  simulationRunCancelRequestedEventDataSchema,
  simulationRunCutAtLimitRecordedEventDataSchema,
  simulationRunDeletedEventDataSchema,
  simulationRunMetadataRefreshedEventDataSchema,
  simulationRunHooksRecordedEventDataSchema,
  simulationRunRedTeamReportRecordedEventDataSchema,
  simulationRunStartedEventDataSchema,
  simulationSetArchivedEventDataSchema,
  simulationTextMessageEndEventDataSchema,
  simulationTextMessageStartEventDataSchema,
  simulationRunStartKey,
} from "@langwatch/scenario-contract";

import { hooksFingerprint } from "../rules/scenario-run-hooks.rules.ts";

/**
 * The pure simulation-processing commands, defined from event data schemas.
 * queueRun, computeRunMetrics, finishRun and recordEvaluations carry logic or
 * DI and are hand-written classes in sibling *.commands.ts files.
 */

const StartRunCommand = defineCommand({
  commandType: "lw.simulation_run.start",
  eventType: "lw.simulation_run.started",
  eventVersion: "2026-02-01",
  aggregateType: "simulation_run",
  schema: simulationRunStartedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) =>
    simulationRunStartKey({ projectId: d.tenantId, scenarioRunId: d.scenarioRunId }),
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.scenario.id": d.scenarioId,
    "payload.batchRun.id": d.batchRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:start-run`,
});

const MessageSnapshotCommand = defineCommand({
  commandType: "lw.simulation_run.message_snapshot",
  eventType: "lw.simulation_run.message_snapshot",
  eventVersion: "2026-02-01",
  aggregateType: "simulation_run",
  schema: simulationMessageSnapshotEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:messageSnapshot:${d.occurredAt}`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.messages.count": d.messages.length,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:message-snapshot`,
});

const TextMessageStartCommand = defineCommand({
  commandType: "lw.simulation_run.text_message_start",
  eventType: "lw.simulation_run.text_message_start",
  eventVersion: "2026-02-01",
  aggregateType: "simulation_run",
  schema: simulationTextMessageStartEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:textMessageStart:${d.messageId}`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.message.id": d.messageId,
    "payload.role": d.role,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:text-message-start:${d.messageId}`,
});

const TextMessageEndCommand = defineCommand({
  commandType: "lw.simulation_run.text_message_end",
  eventType: "lw.simulation_run.text_message_end",
  eventVersion: "2026-02-01",
  aggregateType: "simulation_run",
  schema: simulationTextMessageEndEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:textMessageEnd:${d.messageId}`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.message.id": d.messageId,
    "payload.role": d.role,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:text-message-end:${d.messageId}`,
});

const RecordAgentInstanceCommand = defineCommand({
  commandType: "lw.simulation_run.record_agent_instance",
  eventType: "lw.simulation_run.agent_instance_recorded",
  eventVersion: "2026-08-30",
  aggregateType: "simulation_run",
  schema: simulationRunAgentInstanceRecordedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:recordAgentInstance`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.agentInstance.hostname": d.agentInstance.hostname,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:record-agent-instance`,
});

const RecordCutAtLimitCommand = defineCommand({
  commandType: "lw.simulation_run.record_cut_at_limit",
  eventType: "lw.simulation_run.cut_at_limit_recorded",
  eventVersion: "2026-09-09",
  aggregateType: "simulation_run",
  schema: simulationRunCutAtLimitRecordedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:recordCutAtLimit`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:record-cut-at-limit`,
});
export const RefreshMetadataCommand = defineCommand({
  commandType: "lw.simulation_run.refresh_metadata",
  eventType: "lw.simulation_run.metadata_refreshed",
  eventVersion: "2026-10-27",
  aggregateType: "simulation_run",
  schema: simulationRunMetadataRefreshedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  // Keyed on the attempt: run id and occurredAt are identical across re-drives of one call.
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:refreshMetadata:${d.attemptId}`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:refresh-metadata:${d.attemptId}`,
});

const RecordRedTeamReportCommand = defineCommand({
  commandType: "lw.simulation_run.record_red_team_report",
  eventType: "lw.simulation_run.red_team_report_recorded",
  eventVersion: "2026-11-17",
  aggregateType: "simulation_run",
  schema: simulationRunRedTeamReportRecordedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:recordRedTeamReport`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.redTeam.outcome": d.report.outcome,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:record-red-team-report`,
});

const RecordHooksCommand = defineCommand({
  commandType: "lw.simulation_run.record_hooks",
  eventType: "lw.simulation_run.hooks_recorded",
  eventVersion: "2026-10-16",
  aggregateType: "simulation_run",
  schema: simulationRunHooksRecordedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  // A resend with other results is a new event, stored after the earlier one; an unchanged
  // retry keeps the same key and collapses onto it.
  idempotencyKey: (d) =>
    `${d.tenantId}:${d.scenarioRunId}:recordHooks:${d.occurredAt}:${hooksFingerprint(d.hooks)}`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
    "payload.hooks.setup.status": d.hooks.setup?.status ?? "none",
    "payload.hooks.teardown.status": d.hooks.teardown?.status ?? "none",
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:record-hooks`,
});

const CancelRunCommand = defineCommand({
  commandType: "lw.simulation_run.cancel",
  eventType: "lw.simulation_run.cancel_requested",
  eventVersion: "2026-04-06",
  aggregateType: "simulation_run",
  schema: simulationRunCancelRequestedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:cancelRun`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:cancel-run`,
});

const DeleteRunCommand = defineCommand({
  commandType: "lw.simulation_run.delete",
  eventType: "lw.simulation_run.deleted",
  eventVersion: "2026-02-01",
  aggregateType: "simulation_run",
  schema: simulationRunDeletedEventDataSchema,
  aggregateId: (d) => d.scenarioRunId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioRunId}:deleteRun`,
  spanAttributes: (d) => ({
    "payload.scenarioRun.id": d.scenarioRunId,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioRunId}:delete-run`,
});

/**
 * Archive a whole scenario set in one shot — one event, not N per-run
 * deletes. Aggregate is `simulation_set`; payload carries `scenarioRunIds`
 * so replay is deterministic. Per-run fold wiring tracked in lw#3636.
 */
export const ArchiveSetCommand = defineCommand({
  commandType: "lw.simulation_set.archive",
  eventType: "lw.simulation_set.archived",
  eventVersion: "2026-05-04",
  aggregateType: "simulation_set",
  schema: simulationSetArchivedEventDataSchema,
  aggregateId: (d) => d.scenarioSetId,
  idempotencyKey: (d) => `${d.tenantId}:${d.scenarioSetId}:archiveSet`,
  spanAttributes: (d) => ({
    "payload.scenarioSet.id": d.scenarioSetId,
    "payload.scenarioRun.count": d.scenarioRunIds.length,
  }),
  makeJobId: (d) => `${d.tenantId}:${d.scenarioSetId}:archive-set`,
});

export class SimulationProcessingCommandsAdapter {
  static create(): SimulationProcessingCommandsAdapter {
    return new SimulationProcessingCommandsAdapter();
  }

  readonly startRun = StartRunCommand;
  readonly messageSnapshot = MessageSnapshotCommand;
  readonly textMessageStart = TextMessageStartCommand;
  readonly textMessageEnd = TextMessageEndCommand;
  readonly cancelRun = CancelRunCommand;
  readonly deleteRun = DeleteRunCommand;
  readonly recordAgentInstance = RecordAgentInstanceCommand;
  readonly recordCutAtLimit = RecordCutAtLimitCommand;
  readonly refreshMetadata = RefreshMetadataCommand;
  readonly recordHooks = RecordHooksCommand;
  readonly recordRedTeamReport = RecordRedTeamReportCommand;
  readonly archiveSet = ArchiveSetCommand;

  private constructor() {}
}

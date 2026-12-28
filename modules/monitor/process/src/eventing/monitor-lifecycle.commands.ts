import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventSchema, EventUtils } from "@langwatch/eventing";
import {
  MONITOR_AGGREGATE_TYPE,
  MONITOR_DELETED_EVENT_TYPE,
  MONITOR_DELETED_EVENT_VERSION,
  MONITOR_REPLICATED_EVENT_TYPE,
  MONITOR_REPLICATED_EVENT_VERSION,
  monitorDeletedEventDataSchema,
  monitorReplicatedEventDataSchema,
} from "@langwatch/monitor-contract";
import { z } from "zod";

const RECORD_MONITOR_DELETED_COMMAND_TYPE = "lw.monitor.record_deleted" as const;

const recordMonitorDeletedCommandDataSchema = monitorDeletedEventDataSchema;
export type RecordMonitorDeletedCommandData = z.infer<typeof recordMonitorDeletedCommandDataSchema>;

export const monitorDeletedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(MONITOR_DELETED_EVENT_TYPE),
  version: z.literal(MONITOR_DELETED_EVENT_VERSION),
  data: monitorDeletedEventDataSchema,
});
type MonitorDeletedEvent = z.infer<typeof monitorDeletedEventSchema>;

/**
 * Records that a monitor row was removed. A monitor is deleted once, so the key is its id
 * alone: a redelivered command records nothing new.
 */
export class RecordMonitorDeletedCommand implements CommandHandler<
  Command<RecordMonitorDeletedCommandData>,
  MonitorDeletedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_MONITOR_DELETED_COMMAND_TYPE,
    recordMonitorDeletedCommandDataSchema,
    "Record that a monitor was deleted",
  );

  handle(command: Command<RecordMonitorDeletedCommandData>): MonitorDeletedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<MonitorDeletedEvent>({
        aggregateType: MONITOR_AGGREGATE_TYPE,
        aggregateId: data.monitorId,
        tenantId: createTenantId(command.tenantId),
        type: MONITOR_DELETED_EVENT_TYPE,
        version: MONITOR_DELETED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.projectId}:${data.monitorId}:deleted`,
      }),
    ];
  }

  static getAggregateId(payload: RecordMonitorDeletedCommandData): string {
    return payload.monitorId;
  }

  static getSpanAttributes(
    payload: RecordMonitorDeletedCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.project.id": payload.projectId,
      "payload.monitor.id": payload.monitorId,
    };
  }
}

const RECORD_MONITOR_REPLICATED_COMMAND_TYPE = "lw.monitor.record_replicated" as const;

const recordMonitorReplicatedCommandDataSchema = monitorReplicatedEventDataSchema;
export type RecordMonitorReplicatedCommandData = z.infer<
  typeof recordMonitorReplicatedCommandDataSchema
>;

export const monitorReplicatedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(MONITOR_REPLICATED_EVENT_TYPE),
  version: z.literal(MONITOR_REPLICATED_EVENT_VERSION),
  data: monitorReplicatedEventDataSchema,
});
type MonitorReplicatedEvent = z.infer<typeof monitorReplicatedEventSchema>;

/**
 * Records that a monitor was made as a copy of another. The copy is created once, so the key
 * is its id alone: a redelivered command records nothing new.
 */
export class RecordMonitorReplicatedCommand implements CommandHandler<
  Command<RecordMonitorReplicatedCommandData>,
  MonitorReplicatedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_MONITOR_REPLICATED_COMMAND_TYPE,
    recordMonitorReplicatedCommandDataSchema,
    "Record that a monitor was replicated",
  );

  handle(command: Command<RecordMonitorReplicatedCommandData>): MonitorReplicatedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<MonitorReplicatedEvent>({
        aggregateType: MONITOR_AGGREGATE_TYPE,
        aggregateId: data.monitorId,
        tenantId: createTenantId(command.tenantId),
        type: MONITOR_REPLICATED_EVENT_TYPE,
        version: MONITOR_REPLICATED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.projectId}:${data.monitorId}:replicated`,
      }),
    ];
  }

  static getAggregateId(payload: RecordMonitorReplicatedCommandData): string {
    return payload.monitorId;
  }

  static getSpanAttributes(
    payload: RecordMonitorReplicatedCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.project.id": payload.projectId,
      "payload.monitor.id": payload.monitorId,
      "payload.source_project.id": payload.sourceProjectId,
      "payload.source_monitor.id": payload.sourceMonitorId,
    };
  }
}

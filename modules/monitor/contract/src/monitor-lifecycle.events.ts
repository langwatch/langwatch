import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Monitor's lifecycle facts, which peers react to from their own side (§9). */
export const MONITOR_LIFECYCLE_PIPELINE_NAME = "monitor_lifecycle" as const;
export const MONITOR_AGGREGATE_TYPE = "monitor" as const;
export const MONITOR_DELETED_EVENT_TYPE = "lw.monitor.deleted" as const;
export const MONITOR_DELETED_EVENT_VERSION = "2026-12-18" as const;

/** Ids only: a peer reads anything else through `MonitorApi`, never the event. */
const monitorDeletedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface MonitorDeletedEventDataSchema extends Named<
  typeof monitorDeletedEventDataSchemaDefinition
> {}
export const monitorDeletedEventDataSchema: MonitorDeletedEventDataSchema =
  monitorDeletedEventDataSchemaDefinition;
export type MonitorDeletedEventData = z.infer<typeof monitorDeletedEventDataSchema>;

export const MONITOR_REPLICATED_EVENT_TYPE = "lw.monitor.replicated" as const;
export const MONITOR_REPLICATED_EVENT_VERSION = "2026-12-18" as const;

/** The copy's ids in the target project, and the source it was made from. */
const monitorReplicatedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  sourceProjectId: z.string().min(1),
  sourceMonitorId: z.string().min(1),
  /** The user who asked for the copy; null when it was made with no actor. */
  actorId: z.string().min(1).nullable(),
  occurredAt: z.number().int().nonnegative(),
});
export interface MonitorReplicatedEventDataSchema extends Named<
  typeof monitorReplicatedEventDataSchemaDefinition
> {}
export const monitorReplicatedEventDataSchema: MonitorReplicatedEventDataSchema =
  monitorReplicatedEventDataSchemaDefinition;
export type MonitorReplicatedEventData = z.infer<typeof monitorReplicatedEventDataSchema>;

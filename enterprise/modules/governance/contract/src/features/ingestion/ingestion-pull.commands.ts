import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  ingestionPullAgentsListedEventDataSchema,
  ingestionPullAgentsListingRefusedEventDataSchema,
  ingestionPullAgentsListingRequestedEventDataSchema,
  ingestionPullConfiguredCommandDataSchema,
  ingestionPullDisabledEventDataSchema,
  ingestionPullRunCompletedEventDataSchema,
  ingestionPullPeopleListedEventDataSchema,
  ingestionPullPeopleListingRefusedEventDataSchema,
  ingestionPullPeopleListingRequestedEventDataSchema,
  ingestionPullRunFailedEventDataSchema,
  ingestionPullRunSkippedEventDataSchema,
} from "./ingestion-pull.events.ts";

export const INGESTION_PULL_COMMAND_TYPES = {
  CONFIGURE: "lw.obs.ingestion_pull.configure",
  DISABLE: "lw.obs.ingestion_pull.disable",
  RECORD_RUN_COMPLETED: "lw.obs.ingestion_pull.record_run_completed",
  RECORD_RUN_FAILED: "lw.obs.ingestion_pull.record_run_failed",
  RECORD_RUN_SKIPPED: "lw.obs.ingestion_pull.record_run_skipped",
  REQUEST_AGENTS_LISTING: "lw.obs.ingestion_pull.request_agents_listing",
  RECORD_AGENTS_LISTED: "lw.obs.ingestion_pull.record_agents_listed",
  RECORD_AGENTS_LISTING_REFUSED: "lw.obs.ingestion_pull.record_agents_listing_refused",
  REQUEST_PEOPLE_LISTING: "lw.obs.ingestion_pull.request_people_listing",
  RECORD_PEOPLE_LISTED: "lw.obs.ingestion_pull.record_people_listed",
  RECORD_PEOPLE_LISTING_REFUSED: "lw.obs.ingestion_pull.record_people_listing_refused",
} as const;
export const INGESTION_PULL_PROCESSING_COMMAND_TYPES = Object.values(INGESTION_PULL_COMMAND_TYPES);

const configureIngestionPullCommandSchemaDefinition = z
  .object({
    tenantId: z.string().min(1),
    occurredAt: z.number().int().nonnegative().optional(),
    data: ingestionPullConfiguredCommandDataSchema,
  })
  .strict();
export interface ConfigureIngestionPullCommandSchema extends Named<
  typeof configureIngestionPullCommandSchemaDefinition
> {}
export const configureIngestionPullCommandSchema: ConfigureIngestionPullCommandSchema =
  configureIngestionPullCommandSchemaDefinition;
const disableIngestionPullCommandSchemaDefinition = z
  .object({
    tenantId: z.string().min(1),
    occurredAt: z.number().int().nonnegative().optional(),
    data: ingestionPullDisabledEventDataSchema,
  })
  .strict();
export interface DisableIngestionPullCommandSchema extends Named<
  typeof disableIngestionPullCommandSchemaDefinition
> {}
export const disableIngestionPullCommandSchema: DisableIngestionPullCommandSchema =
  disableIngestionPullCommandSchemaDefinition;
const recordIngestionPullRunCompletedCommandSchemaDefinition = z
  .object({
    tenantId: z.string().min(1),
    occurredAt: z.number().int().nonnegative().optional(),
    data: ingestionPullRunCompletedEventDataSchema,
  })
  .strict();
export interface RecordIngestionPullRunCompletedCommandSchema extends Named<
  typeof recordIngestionPullRunCompletedCommandSchemaDefinition
> {}
export const recordIngestionPullRunCompletedCommandSchema: RecordIngestionPullRunCompletedCommandSchema =
  recordIngestionPullRunCompletedCommandSchemaDefinition;
const recordIngestionPullRunFailedCommandSchemaDefinition = z
  .object({
    tenantId: z.string().min(1),
    occurredAt: z.number().int().nonnegative().optional(),
    data: ingestionPullRunFailedEventDataSchema,
  })
  .strict();
export interface RecordIngestionPullRunFailedCommandSchema extends Named<
  typeof recordIngestionPullRunFailedCommandSchemaDefinition
> {}
export const recordIngestionPullRunFailedCommandSchema: RecordIngestionPullRunFailedCommandSchema =
  recordIngestionPullRunFailedCommandSchemaDefinition;

function commandOf<Data extends z.ZodType>(data: Data) {
  return z
    .object({
      tenantId: z.string().min(1),
      occurredAt: z.number().int().nonnegative().optional(),
      data,
    })
    .strict();
}
export const recordIngestionPullRunSkippedCommandSchema = commandOf(
  ingestionPullRunSkippedEventDataSchema,
);
export const requestIngestionPullAgentsListingCommandSchema = commandOf(
  ingestionPullAgentsListingRequestedEventDataSchema,
);
export const recordIngestionPullAgentsListedCommandSchema = commandOf(
  ingestionPullAgentsListedEventDataSchema,
);
export const recordIngestionPullAgentsListingRefusedCommandSchema = commandOf(
  ingestionPullAgentsListingRefusedEventDataSchema,
);
export const requestIngestionPullPeopleListingCommandSchema = commandOf(
  ingestionPullPeopleListingRequestedEventDataSchema,
);
export const recordIngestionPullPeopleListedCommandSchema = commandOf(
  ingestionPullPeopleListedEventDataSchema,
);
export const recordIngestionPullPeopleListingRefusedCommandSchema = commandOf(
  ingestionPullPeopleListingRefusedEventDataSchema,
);

export type ConfigureIngestionPullCommand = z.infer<typeof configureIngestionPullCommandSchema>;
export type DisableIngestionPullCommand = z.infer<typeof disableIngestionPullCommandSchema>;
export type RecordIngestionPullRunCompletedCommand = z.infer<
  typeof recordIngestionPullRunCompletedCommandSchema
>;
export type RecordIngestionPullRunFailedCommand = z.infer<
  typeof recordIngestionPullRunFailedCommandSchema
>;
export type RecordIngestionPullRunSkippedCommand = z.infer<
  typeof recordIngestionPullRunSkippedCommandSchema
>;
export type RequestIngestionPullAgentsListingCommand = z.infer<
  typeof requestIngestionPullAgentsListingCommandSchema
>;
export type RecordIngestionPullAgentsListedCommand = z.infer<
  typeof recordIngestionPullAgentsListedCommandSchema
>;
export type RecordIngestionPullAgentsListingRefusedCommand = z.infer<
  typeof recordIngestionPullAgentsListingRefusedCommandSchema
>;
export type RequestIngestionPullPeopleListingCommand = z.infer<
  typeof requestIngestionPullPeopleListingCommandSchema
>;
export type RecordIngestionPullPeopleListedCommand = z.infer<
  typeof recordIngestionPullPeopleListedCommandSchema
>;
export type RecordIngestionPullPeopleListingRefusedCommand = z.infer<
  typeof recordIngestionPullPeopleListingRefusedCommandSchema
>;
export type IngestionPullProcessingCommandType =
  (typeof INGESTION_PULL_PROCESSING_COMMAND_TYPES)[number];

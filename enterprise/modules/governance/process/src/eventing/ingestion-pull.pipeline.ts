import {
  INGESTION_PULL_AGGREGATE_TYPE,
  INGESTION_PULL_COMMAND_TYPES,
  INGESTION_PULL_EVENT_TYPES,
  INGESTION_PULL_EVENT_VERSIONS,
  ingestionPullConfiguredCommandDataSchema,
  ingestionPullDisabledEventDataSchema,
  ingestionPullRunCompletedEventDataSchema,
  ingestionPullRunFailedEventDataSchema,
  ingestionPullRunSkippedEventDataSchema,
  type IngestionPullProcessingEvent,
  ingestionPullConfiguredEventSchema,
  ingestionPullDisabledEventSchema,
  ingestionPullRunCompletedEventSchema,
  ingestionPullRunFailedEventSchema,
  ingestionPullRunSkippedEventSchema,
  ingestionPullAgentsListingRequestedEventSchema,
  ingestionPullAgentsListedEventSchema,
  ingestionPullAgentsListingRefusedEventSchema,
  ingestionPullPeopleListingRequestedEventSchema,
  ingestionPullPeopleListedEventSchema,
  ingestionPullPeopleListingRefusedEventSchema,
} from "@langwatch/enterprise-governance-contract";
import {
  defineAggregate,
  defineCommand,
  defineEventingModule,
  definePipeline,
  type Event,
  type EventingSetup,
  type Projection,
  type RegisteredCommand,
  type RetentionPolicyResolver,
  type StateProjectionStore,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { GovernanceModule } from "../app/governance.app.ts";
import type { GovernanceRepositories } from "../repositories/governance.repositories.ts";
import {
  RecordIngestionPullAgentsListedCommand,
  RecordIngestionPullAgentsListingRefusedCommand,
  RecordIngestionPullPeopleListedCommand,
  RecordIngestionPullPeopleListingRefusedCommand,
  RequestIngestionPullAgentsListingCommand,
  RequestIngestionPullPeopleListingCommand,
} from "./ingestion-pull-listing.commands.ts";
import {
  type IngestionPullRunStatusData,
  IngestionPullRunStatusEventingProjection,
} from "./ingestion-pull-run-status-eventing.projection.ts";
import type { IngestionPullProcess } from "./ingestion-pull.process.ts";
import { INGESTION_PULL_PROCESS_NAME } from "./ingestion-pull.process.ts";

type EventingIngestionPullEvent = IngestionPullProcessingEvent & Event;

type IngestionPullEventingAdapterOptions = {
  runStatusStore: StateProjectionStore<IngestionPullRunStatusData>;
  /** Absent until a process composes the pull runner; commands and run status still land. */
  process?: IngestionPullProcess;
  /** Each tenant's retention, stamped on the source's event rows. */
  retention?: RetentionPolicyResolver | undefined;
};

export type IngestionPullDefinition = StaticPipelineDefinition<
  EventingIngestionPullEvent,
  Record<string, Projection>,
  RegisteredCommand
>;

const INGESTION_PULL_PIPELINE_NAME = "ingestion_pull_processing" as const;

export class IngestionPullEventingAdapter {
  private constructor(private readonly options: IngestionPullEventingAdapterOptions) {}

  static create(options: IngestionPullEventingAdapterOptions): IngestionPullEventingAdapter {
    return new IngestionPullEventingAdapter(options);
  }

  static commandHandlers(): {
    configure: typeof ConfigureIngestionPullCommand;
    disable: typeof DisableIngestionPullCommand;
    recordRunCompleted: typeof RecordIngestionPullRunCompletedCommand;
    recordRunFailed: typeof RecordIngestionPullRunFailedCommand;
    recordRunSkipped: typeof RecordIngestionPullRunSkippedCommand;
    requestAgentsListing: typeof RequestIngestionPullAgentsListingCommand;
    recordAgentsListed: typeof RecordIngestionPullAgentsListedCommand;
    recordAgentsListingRefused: typeof RecordIngestionPullAgentsListingRefusedCommand;
    requestPeopleListing: typeof RequestIngestionPullPeopleListingCommand;
    recordPeopleListed: typeof RecordIngestionPullPeopleListedCommand;
    recordPeopleListingRefused: typeof RecordIngestionPullPeopleListingRefusedCommand;
  } {
    return {
      configure: ConfigureIngestionPullCommand,
      disable: DisableIngestionPullCommand,
      recordRunCompleted: RecordIngestionPullRunCompletedCommand,
      recordRunFailed: RecordIngestionPullRunFailedCommand,
      recordRunSkipped: RecordIngestionPullRunSkippedCommand,
      requestAgentsListing: RequestIngestionPullAgentsListingCommand,
      recordAgentsListed: RecordIngestionPullAgentsListedCommand,
      recordAgentsListingRefused: RecordIngestionPullAgentsListingRefusedCommand,
      requestPeopleListing: RequestIngestionPullPeopleListingCommand,
      recordPeopleListed: RecordIngestionPullPeopleListedCommand,
      recordPeopleListingRefused: RecordIngestionPullPeopleListingRefusedCommand,
    } as const;
  }

  build(): IngestionPullDefinition {
    const pipeline = definePipeline({
      name: INGESTION_PULL_PIPELINE_NAME,
      aggregate: defineAggregate({
        type: INGESTION_PULL_AGGREGATE_TYPE,
      }),
    })
      .withEvents([
        ingestionPullConfiguredEventSchema,
        ingestionPullDisabledEventSchema,
        ingestionPullRunCompletedEventSchema,
        ingestionPullRunFailedEventSchema,
        ingestionPullRunSkippedEventSchema,
        ingestionPullAgentsListingRequestedEventSchema,
        ingestionPullAgentsListedEventSchema,
        ingestionPullAgentsListingRefusedEventSchema,
        ingestionPullPeopleListingRequestedEventSchema,
        ingestionPullPeopleListedEventSchema,
        ingestionPullPeopleListingRefusedEventSchema,
      ])
      .withPostgresProjection(
        IngestionPullRunStatusEventingProjection.create(this.options.runStatusStore),
      )
      .withCommand("configure", ConfigureIngestionPullCommand)
      .withCommand("disable", DisableIngestionPullCommand)
      .withCommand("recordRunCompleted", RecordIngestionPullRunCompletedCommand)
      .withCommand("recordRunFailed", RecordIngestionPullRunFailedCommand)
      .withCommand("recordRunSkipped", RecordIngestionPullRunSkippedCommand)
      .withCommand("requestAgentsListing", RequestIngestionPullAgentsListingCommand)
      .withCommand("recordAgentsListed", RecordIngestionPullAgentsListedCommand)
      .withCommand("recordAgentsListingRefused", RecordIngestionPullAgentsListingRefusedCommand)
      .withCommand("requestPeopleListing", RequestIngestionPullPeopleListingCommand)
      .withCommand("recordPeopleListed", RecordIngestionPullPeopleListedCommand)
      .withCommand("recordPeopleListingRefused", RecordIngestionPullPeopleListingRefusedCommand);
    if (this.options.retention) pipeline.withRetention(this.options.retention);
    if (this.options.process) {
      pipeline.withProcessManager(
        INGESTION_PULL_PROCESS_NAME,
        this.options.process.processManager(),
      );
    }
    return pipeline.build();
  }
}

const ConfigureIngestionPullCommand = defineCommand({
  commandType: INGESTION_PULL_COMMAND_TYPES.CONFIGURE,
  eventType: INGESTION_PULL_EVENT_TYPES.CONFIGURED,
  eventVersion: INGESTION_PULL_EVENT_VERSIONS.CONFIGURED,
  aggregateType: INGESTION_PULL_AGGREGATE_TYPE,
  schema: ingestionPullConfiguredCommandDataSchema,
  aggregateId: (data) => data.sourceId,
  idempotencyKey: (data) => `${data.sourceId}:ingestion_pull:configure:${data.configVersion}`,
  spanAttributes: (data) => ({ "payload.source_id": data.sourceId }),
  makeJobId: (data) => `${data.sourceId}:ingestion_pull:configure:${data.configVersion}`,
});

const DisableIngestionPullCommand = defineCommand({
  commandType: INGESTION_PULL_COMMAND_TYPES.DISABLE,
  eventType: INGESTION_PULL_EVENT_TYPES.DISABLED,
  eventVersion: INGESTION_PULL_EVENT_VERSIONS.DISABLED,
  aggregateType: INGESTION_PULL_AGGREGATE_TYPE,
  schema: ingestionPullDisabledEventDataSchema,
  aggregateId: (data) => data.sourceId,
  idempotencyKey: (data) => `${data.sourceId}:ingestion_pull:disable:${data.configVersion}`,
  spanAttributes: (data) => ({ "payload.source_id": data.sourceId }),
  makeJobId: (data) => `${data.sourceId}:ingestion_pull:disable:${data.configVersion}`,
});

const RecordIngestionPullRunCompletedCommand = defineCommand({
  commandType: INGESTION_PULL_COMMAND_TYPES.RECORD_RUN_COMPLETED,
  eventType: INGESTION_PULL_EVENT_TYPES.RUN_COMPLETED,
  eventVersion: INGESTION_PULL_EVENT_VERSIONS.RUN_COMPLETED,
  aggregateType: INGESTION_PULL_AGGREGATE_TYPE,
  schema: ingestionPullRunCompletedEventDataSchema,
  aggregateId: (data) => data.sourceId,
  idempotencyKey: (data) => `${data.sourceId}:ingestion_pull:${data.runId}:completed`,
  spanAttributes: (data) => ({
    "payload.source_id": data.sourceId,
    "payload.run_id": data.runId,
    "payload.event_count": data.eventCount,
  }),
  makeJobId: (data) => `${data.sourceId}:ingestion_pull:${data.runId}:completed`,
});

const RecordIngestionPullRunFailedCommand = defineCommand({
  commandType: INGESTION_PULL_COMMAND_TYPES.RECORD_RUN_FAILED,
  eventType: INGESTION_PULL_EVENT_TYPES.RUN_FAILED,
  eventVersion: INGESTION_PULL_EVENT_VERSIONS.RUN_FAILED,
  aggregateType: INGESTION_PULL_AGGREGATE_TYPE,
  schema: ingestionPullRunFailedEventDataSchema,
  aggregateId: (data) => data.sourceId,
  idempotencyKey: (data) => `${data.sourceId}:ingestion_pull:${data.runId}:failed`,
  spanAttributes: (data) => ({
    "payload.source_id": data.sourceId,
    "payload.run_id": data.runId,
  }),
  makeJobId: (data) => `${data.sourceId}:ingestion_pull:${data.runId}:failed`,
});

const RecordIngestionPullRunSkippedCommand = defineCommand({
  commandType: INGESTION_PULL_COMMAND_TYPES.RECORD_RUN_SKIPPED,
  eventType: INGESTION_PULL_EVENT_TYPES.RUN_SKIPPED,
  eventVersion: INGESTION_PULL_EVENT_VERSIONS.RUN_SKIPPED,
  aggregateType: INGESTION_PULL_AGGREGATE_TYPE,
  schema: ingestionPullRunSkippedEventDataSchema,
  aggregateId: (data) => data.sourceId,
  idempotencyKey: (data) => `${data.sourceId}:ingestion_pull:${data.runId}:skipped`,
  spanAttributes: (data) => ({
    "payload.source_id": data.sourceId,
    "payload.run_id": data.runId,
  }),
  makeJobId: (data) => `${data.sourceId}:ingestion_pull:${data.runId}:skipped`,
});

/** The api only sends; the worker also hosts the pull process manager. */
export const ingestionPullEventing = defineEventingModule({
  pipeline: INGESTION_PULL_PIPELINE_NAME,
  build: ({ app, participation }: EventingSetup<GovernanceRepositories, GovernanceModule>) =>
    app.ingestionPullPipeline({ participation }),
  connect: ({ app, commands }) => app.connectIngestionPull(commands),
});

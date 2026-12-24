import {
  buildProcessDefinition,
  buildProcessManager,
  type ProcessEventEnvelope,
} from "@langwatch/eventing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  type IngestionPullListingOutcomeChannel,
  IngestionPullListingService,
} from "../../features/ingestion-pull/services/ingestion-pull-listing.service.ts";
import type { IngestionPullMetricsSink } from "../../features/ingestion-pull/services/ingestion-pull-metrics.service.ts";
import {
  type IngestionPullOutcomeChannel,
  type IngestionPullRunner,
  IngestionPullService,
} from "../../features/ingestion-pull/services/ingestion-pull.service.ts";
import {
  type IngestionPullScheduler,
  INGESTION_PULL_PROCESS_NAME,
  IngestionPullProcess,
  type IngestionPullProcessState,
} from "../ingestion-pull.process.ts";

export const CADENCE_MS = 15 * 60_000;

class FixedSchedule implements IngestionPullScheduler {
  nextRunAt(input: { cron: string; after: number }): number {
    return input.after + CADENCE_MS;
  }
}

class UncalledRunner implements IngestionPullRunner {
  run(): Promise<{ nextCursor: string | null; eventCount: number }> {
    return Promise.reject(new Error("uncalled"));
  }
}

class UncalledOutcome implements IngestionPullOutcomeChannel {
  completed(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
  failed(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
  skipped(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
}

class UncalledListingOutcome implements IngestionPullListingOutcomeChannel {
  agentsListed(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
  agentsListingRefused(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
  peopleListed(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
  peopleListingRefused(): Promise<void> {
    return Promise.reject(new Error("uncalled"));
  }
}

export class NoMetrics implements IngestionPullMetricsSink {
  count(): void {}
  observeDuration(): void {}
}

const uncalled = () => Promise.reject(new Error("uncalled"));

const uncalledExecution = () =>
  IngestionPullService.create({
    projects: createApiFixture<ProjectApi>({ mayRunScheduledWork: async () => true }),
    runPort: new UncalledRunner(),
    outcomePort: new UncalledOutcome(),
    metrics: new NoMetrics(),
  });

/** The process manager exactly as the pipeline mounts it, over the given pull execution. */
export function ingestionPullManager({ execution }: { execution: IngestionPullService }) {
  const process = IngestionPullProcess.create({
    schedule: new FixedSchedule(),
    execution,
    listing: IngestionPullListingService.create({
      sources: { findById: uncalled },
      agents: { syncFromSource: uncalled },
      people: { syncFromSource: uncalled },
      outcomes: new UncalledListingOutcome(),
    }),
  });
  return buildProcessManager({
    name: INGESTION_PULL_PROCESS_NAME,
    applier: process.processManager(),
  });
}

/** The mounted process manager's definition, with every effect uncalled. */
export function ingestionPullDefinition() {
  return buildProcessDefinition(ingestionPullManager({ execution: uncalledExecution() }).config);
}

const ref = {
  processName: INGESTION_PULL_PROCESS_NAME,
  projectId: "project-1",
  processKey: "source-1",
};

export function configuredState(
  overrides: Partial<IngestionPullProcessState> = {},
): IngestionPullProcessState {
  return {
    sourceId: "source-1",
    enabled: true,
    cron: "*/15 * * * *",
    cursor: "cursor-1",
    currentRun: null,
    currentAgentsListing: null,
    currentPeopleListing: null,
    ...overrides,
  };
}

export function onEvent({
  state,
  eventType,
  data,
  occurredAt = 1_000,
  now = occurredAt,
}: {
  state: IngestionPullProcessState;
  eventType: string;
  data: ProcessEventEnvelope["payload"];
  occurredAt?: number;
  now?: number;
}) {
  return ingestionPullDefinition().evolve({
    previousState: state,
    ref,
    input: {
      kind: "event",
      event: {
        eventId: `${eventType}:${occurredAt}`,
        eventType,
        occurredAt,
        tenantId: "project-1",
        projectId: "project-1",
        processKey: "source-1",
        payload: data,
      },
      now,
    },
  });
}

export function onWake({
  state,
  scheduledFor,
  now = scheduledFor,
}: {
  state: IngestionPullProcessState;
  scheduledFor: number;
  now?: number;
}) {
  return ingestionPullDefinition().evolve({
    previousState: state,
    ref,
    input: { kind: "wake", scheduledFor, now },
  });
}

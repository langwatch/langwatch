import {
  PULL_FAILED_ERROR_CODE,
  type PullFailure,
  PULL_REFUSED_ERROR_CODE,
} from "@langwatch/enterprise-governance-contract";
import { isDispatchError } from "@langwatch/eventing";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { providerWaitOnError } from "../rules/ingestion-pull-cooldown.rules.ts";
import type { ScheduledListingOutcome } from "./ingestion-pull-listing.service.ts";
import type { IngestionPullMetricsSink } from "./ingestion-pull-metrics.service.ts";

/** One scheduled pull run, as the worker composition root hands it in. */
export type IngestionPullRun = {
  sourceId: string;
  runId: string;
  scheduledFor: number;
  cursor: string | null;
  /** The run this one takes over from, when that run outlived its allowance. */
  abandonedRunId?: string;
};

export interface IngestionPullRunner {
  run(input: { sourceId: string; cursor: string | null }): Promise<IngestionPullRunResult>;
}

/** What one run read; the optional fields stay absent until the runner reports them. */
export type IngestionPullRunResult = {
  nextCursor: string | null;
  eventCount: number;
  errorCount?: number;
  completeness?: "complete" | "truncated";
  unreadPage?: true;
  failure?: PullFailure;
  readThroughAt?: number | null;
};

export interface IngestionPullOutcomeChannel {
  completed(input: {
    tenantId: string;
    occurredAt: number;
    sourceId: string;
    runId: string;
    scheduledFor: number;
    nextCursor: string | null;
    eventCount: number;
    errorCount?: number;
    completeness?: "complete" | "truncated";
    unreadPage?: true;
    readThroughAt?: number | null;
  }): Promise<void>;

  failed(input: {
    tenantId: string;
    occurredAt: number;
    sourceId: string;
    runId: string;
    scheduledFor: number;
    error: string;
    errorCode: string;
    retryable: false;
    retryAfterMs?: number | null;
    replacedByRunId?: string;
    nextCursor?: string | null;
    eventCount?: number;
    errorCount?: number;
  }): Promise<void>;

  /** Frees a run that asked the provider nothing; the source's history shows none of it. */
  skipped(input: {
    tenantId: string;
    occurredAt: number;
    sourceId: string;
    runId: string;
    scheduledFor: number;
  }): Promise<void>;
}

/** Lists a list-only source's agents on its scheduled run; any other source is pulled. */
export interface IngestionPullScheduledListing {
  listAgentsOnSchedule(input: {
    tenantId: string;
    attempt: number;
    run: IngestionPullRun;
  }): Promise<ScheduledListingOutcome>;
}

export const INGESTION_PULL_MAX_ATTEMPTS = 3;
export const INGESTION_PULL_LEASE_DURATION_MS = 10 * 60 * 1000;
export const INGESTION_PULL_CONCURRENCY = 4;

type IngestionPullExecution = {
  tenantId: string;
  attempt: number;
  pull: IngestionPullRun;
};

/** One pull attempt from the durable cursor; ports main's `createIngestionPullRunHandler`. */
export class IngestionPullService {
  private readonly maxAttempts: number;
  private readonly clock: () => number;
  private readonly projects: Pick<ProjectApi, "mayRunScheduledWork">;
  private readonly runPort: IngestionPullRunner;
  private readonly outcomePort: IngestionPullOutcomeChannel;
  private readonly metrics: IngestionPullMetricsSink;
  private readonly logger: Logger;
  private readonly scheduledListing: IngestionPullScheduledListing | undefined;

  private constructor({
    projects,
    runPort,
    outcomePort,
    metrics,
    scheduledListing,
    options = {},
  }: {
    projects: Pick<ProjectApi, "mayRunScheduledWork">;
    runPort: IngestionPullRunner;
    outcomePort: IngestionPullOutcomeChannel;
    metrics: IngestionPullMetricsSink;
    scheduledListing?: IngestionPullScheduledListing;
    options?: { maxAttempts?: number; clock?: () => number; logger?: Logger };
  }) {
    this.scheduledListing = scheduledListing;
    this.projects = projects;
    this.runPort = runPort;
    this.outcomePort = outcomePort;
    this.metrics = metrics;
    this.maxAttempts = options.maxAttempts ?? INGESTION_PULL_MAX_ATTEMPTS;
    this.clock = options.clock ?? Date.now;
    this.logger = options.logger ?? createLogger("langwatch:governance:ingestion-pull-effects");
  }

  static create({
    projects,
    runPort,
    outcomePort,
    metrics,
    scheduledListing,
    options = {},
  }: {
    projects: Pick<ProjectApi, "mayRunScheduledWork">;
    runPort: IngestionPullRunner;
    outcomePort: IngestionPullOutcomeChannel;
    metrics: IngestionPullMetricsSink;
    scheduledListing?: IngestionPullScheduledListing;
    options?: { maxAttempts?: number; clock?: () => number; logger?: Logger };
  }): IngestionPullService {
    return new IngestionPullService({
      projects,
      runPort,
      outcomePort,
      metrics,
      scheduledListing,
      options,
    });
  }

  async execute(input: IngestionPullExecution): Promise<void> {
    // First, and it calls no provider: a run this one replaces is recorded even when it is skipped.
    await this.recordAbandonmentIfReplacing(input);
    if (await this.endedByStanding(input)) return;
    const startedAt = this.clock();
    if (await this.listInsteadOfPulling(input)) return;

    let result: IngestionPullRunResult;
    try {
      result = await this.runPort.run({
        sourceId: input.pull.sourceId,
        cursor: input.pull.cursor,
      });
    } catch (error) {
      await this.settleFailedPull({ input, error });
      return;
    }

    if (result.failure) {
      this.metrics.count("failed_final");
      this.metrics.observeDuration(this.clock() - startedAt);
      await this.outcomePort.failed({
        ...this.runEnvelope(input),
        ...result.failure,
        retryable: false,
        nextCursor: result.nextCursor,
        eventCount: result.eventCount,
        ...(result.errorCount !== undefined ? { errorCount: result.errorCount } : {}),
      });
      return;
    }

    this.metrics.count("completed");
    this.metrics.observeDuration(this.clock() - startedAt);
    await this.outcomePort.completed({
      tenantId: input.tenantId,
      occurredAt: this.clock(),
      sourceId: input.pull.sourceId,
      runId: input.pull.runId,
      scheduledFor: input.pull.scheduledFor,
      ...result,
    });
  }

  /**
   * Whether the run ended before any provider call. A suspended organisation's is skipped and
   * freed, so a lift pulls at the next slot (ADR-209); an unreadable standing fails the run as a
   * thrown pull does.
   */
  private async endedByStanding(input: IngestionPullExecution): Promise<boolean> {
    let mayRun: boolean;
    try {
      mayRun = await this.projects.mayRunScheduledWork({ projectId: input.tenantId });
    } catch (error) {
      await this.settleFailedPull({ input, error });
      return true;
    }
    if (mayRun) return false;
    this.logger.info(
      { sourceId: input.pull.sourceId, runId: input.pull.runId },
      "Skipped an ingestion pull: nobody in the source's organisation stands",
    );
    await this.outcomePort.skipped(this.runEnvelope(input));
    return true;
  }

  /** A list-only source's run is its agent listing: the run settles on the listing's outcome. */
  private async listInsteadOfPulling(input: IngestionPullExecution): Promise<boolean> {
    if (!this.scheduledListing) return false;
    let listed: Awaited<ReturnType<IngestionPullScheduledListing["listAgentsOnSchedule"]>>;
    try {
      listed = await this.scheduledListing.listAgentsOnSchedule({
        tenantId: input.tenantId,
        attempt: input.attempt,
        run: input.pull,
      });
    } catch (error) {
      // A thrown listing retries like a thrown pull and settles the run on the final attempt.
      await this.settleFailedPull({ input, error });
      return true;
    }
    if (listed.outcome === "not_list_only") return false;
    if (listed.outcome === "refused") {
      this.metrics.count("failed_final");
      await this.outcomePort.failed({
        ...this.runEnvelope(input),
        error: `The provider would not list its agents (${listed.reason}).`,
        errorCode: PULL_REFUSED_ERROR_CODE,
        retryable: false,
        retryAfterMs: null,
      });
      return true;
    }
    this.metrics.count("completed");
    await this.outcomePort.completed({
      tenantId: input.tenantId,
      occurredAt: this.clock(),
      sourceId: input.pull.sourceId,
      runId: input.pull.runId,
      scheduledFor: input.pull.scheduledFor,
      nextCursor: input.pull.cursor,
      eventCount: 0,
      errorCount: 0,
      completeness: "complete",
      readThroughAt: null,
    });
    return true;
  }

  /** On every delivery: the abandonment's idempotency key settles a redelivery onto one write. */
  private async recordAbandonmentIfReplacing(input: IngestionPullExecution): Promise<void> {
    const abandonedRunId = input.pull.abandonedRunId;
    if (abandonedRunId === undefined) return;
    await this.outcomePort.failed({
      tenantId: input.tenantId,
      occurredAt: this.clock(),
      sourceId: input.pull.sourceId,
      runId: abandonedRunId,
      scheduledFor: input.pull.scheduledFor,
      error: `Run abandoned after exceeding its allowed duration; replaced by run ${input.pull.runId}.`,
      errorCode: "run_abandoned",
      retryable: false,
      replacedByRunId: input.pull.runId,
    });
  }

  private async settleFailedPull({
    input,
    error,
  }: {
    input: IngestionPullExecution;
    error: unknown;
  }): Promise<void> {
    const detail = error instanceof Error ? error.message : String(error);
    if (isDispatchError(error) && !error.retryable) {
      this.metrics.count("failed_final");
      this.logger.warn(
        { sourceId: input.pull.sourceId, attempt: input.attempt, error },
        "Ingestion pull refused by the provider; not retrying this run",
      );
      const refusal =
        error.customerMessage === undefined
          ? { error: detail, errorCode: PULL_FAILED_ERROR_CODE }
          : { error: error.customerMessage, errorCode: PULL_REFUSED_ERROR_CODE };
      await this.outcomePort.failed({
        ...this.runEnvelope(input),
        ...refusal,
        retryable: false,
        retryAfterMs: this.retryAfterMsOf(error),
      });
      return;
    }
    if (input.attempt < this.maxAttempts) {
      this.metrics.count("failed_retryable");
      this.logger.warn(
        { sourceId: input.pull.sourceId, attempt: input.attempt, error },
        "Ingestion pull failed; retrying from durable cursor",
      );
      throw error;
    }
    this.metrics.count("failed_final");
    await this.outcomePort.failed({
      ...this.runEnvelope(input),
      error: detail,
      errorCode: PULL_FAILED_ERROR_CODE,
      retryable: false,
      retryAfterMs: this.retryAfterMsOf(error),
    });
  }

  /** The wire field: a named wait in milliseconds, null when the provider named none. */
  private retryAfterMsOf(error: unknown) {
    const wait = providerWaitOnError(error);
    return wait.outcome === "named" ? wait.retryAfterMs : null;
  }

  private runEnvelope(input: IngestionPullExecution) {
    return {
      tenantId: input.tenantId,
      occurredAt: this.clock(),
      sourceId: input.pull.sourceId,
      runId: input.pull.runId,
      scheduledFor: input.pull.scheduledFor,
    };
  }
}

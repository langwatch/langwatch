import {
  PULL_FAILED_ERROR_CODE,
  PULL_REFUSED_ERROR_CODE,
} from "@langwatch/enterprise-governance-contract";
import { DispatchError } from "@langwatch/eventing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { IngestionPullMetricsSink } from "../../features/ingestion-pull/services/ingestion-pull-metrics.service.ts";
import type {
  IngestionPullOutcomeChannel,
  IngestionPullRun,
  IngestionPullRunResult,
} from "../../features/ingestion-pull/services/ingestion-pull.service.ts";
import {
  INGESTION_PULL_MAX_ATTEMPTS,
  IngestionPullService,
} from "../../features/ingestion-pull/services/ingestion-pull.service.ts";

type Failed = Parameters<IngestionPullOutcomeChannel["failed"]>[0];
type Skipped = Parameters<IngestionPullOutcomeChannel["skipped"]>[0];
type Completed = Parameters<IngestionPullOutcomeChannel["completed"]>[0];

class RecordingOutcome implements IngestionPullOutcomeChannel {
  readonly completedCalls: Completed[] = [];
  readonly failedCalls: Failed[] = [];
  readonly skippedCalls: Skipped[] = [];
  async completed(input: Completed): Promise<void> {
    this.completedCalls.push(input);
  }
  async failed(input: Failed): Promise<void> {
    this.failedCalls.push(input);
  }
  async skipped(input: Skipped): Promise<void> {
    this.skippedCalls.push(input);
  }
}

class NoMetrics implements IngestionPullMetricsSink {
  count(): void {}
  observeDuration(): void {}
}

function pullService(
  run: () => Promise<IngestionPullRunResult>,
  mayRunScheduledWork: () => Promise<boolean> = async () => true,
) {
  const outcome = new RecordingOutcome();
  const service = IngestionPullService.create({
    projects: createApiFixture<ProjectApi>({ mayRunScheduledWork }),
    runPort: { run },
    outcomePort: outcome,
    metrics: new NoMetrics(),
    options: { clock: () => 7_000, logger: createTestLogger().logger },
  });
  return { service, outcome };
}

const pull = (overrides: Partial<IngestionPullRun> = {}): IngestionPullRun => ({
  sourceId: "source-1",
  runId: "run-2",
  scheduledFor: 5_000,
  cursor: "cursor-1",
  ...overrides,
});

describe("given a run that took over from one that outlived its allowance", () => {
  /** @scenario "A run replaced before it finished records that it was abandoned" */
  it("records the abandonment naming the replacement before asking the provider", async () => {
    const { service, outcome } = pullService(async () => ({ nextCursor: "c2", eventCount: 1 }));
    await service.execute({
      tenantId: "project-1",
      attempt: 1,
      pull: pull({ abandonedRunId: "run-1" }),
    });

    expect(outcome.failedCalls).toEqual([
      expect.objectContaining({
        runId: "run-1",
        errorCode: "run_abandoned",
        retryable: false,
        replacedByRunId: "run-2",
      }),
    ]);
    expect(outcome.completedCalls).toMatchObject([{ runId: "run-2", nextCursor: "c2" }]);
  });
});

describe("given a provider that says too many requests were made", () => {
  /** @scenario "A provider that says too many requests were made is asked only once in that run" */
  it("ends the run on the first attempt and carries away the wait it named", async () => {
    const { service, outcome } = pullService(() =>
      Promise.reject(
        new DispatchError({ message: "429 from provider", retryable: false, retryAfterMs: 60_000 }),
      ),
    );
    await service.execute({ tenantId: "project-1", attempt: 1, pull: pull() });

    expect(outcome.failedCalls).toEqual([
      expect.objectContaining({
        runId: "run-2",
        errorCode: PULL_FAILED_ERROR_CODE,
        retryable: false,
        retryAfterMs: 60_000,
      }),
    ]);
  });

  /** @scenario A refused key ends the run at once and the source keeps its schedule */
  it("records a refused key as failed on the first attempt, without throwing to retry", async () => {
    const { service, outcome } = pullService(() =>
      Promise.reject(
        new DispatchError({
          message: "HTTP 401 (anthropic cost_report): key refused",
          retryable: false,
          customerMessage: "Anthropic refused this key. Check the admin key and its permissions.",
        }),
      ),
    );

    await expect(
      service.execute({ tenantId: "project-1", attempt: 1, pull: pull() }),
    ).resolves.toBeUndefined();

    expect(outcome.failedCalls).toMatchObject([
      {
        sourceId: "source-1",
        errorCode: PULL_REFUSED_ERROR_CODE,
        error: "Anthropic refused this key. Check the admin key and its permissions.",
        retryable: false,
      },
    ]);
    expect(outcome.completedCalls).toEqual([]);
  });

  it("pairs the refused code only with a sentence we wrote", async () => {
    const { service, outcome } = pullService(() =>
      Promise.reject(
        new DispatchError({
          message: "401 body",
          retryable: false,
          customerMessage: "The key was revoked.",
        }),
      ),
    );
    await service.execute({ tenantId: "project-1", attempt: 1, pull: pull() });

    expect(outcome.failedCalls).toMatchObject([
      { errorCode: PULL_REFUSED_ERROR_CODE, error: "The key was revoked.", retryAfterMs: null },
    ]);
  });
});

describe("given a transport failure", () => {
  it("rethrows while attempts remain", async () => {
    const { service, outcome } = pullService(() => Promise.reject(new Error("reset")));

    await expect(
      service.execute({ tenantId: "project-1", attempt: 1, pull: pull() }),
    ).rejects.toThrow("reset");
    expect(outcome.failedCalls).toEqual([]);
  });

  it("records pull_failed once attempts are spent", async () => {
    const { service, outcome } = pullService(() => Promise.reject(new Error("reset")));
    await service.execute({ tenantId: "project-1", attempt: 3, pull: pull() });

    expect(outcome.failedCalls).toMatchObject([
      { errorCode: PULL_FAILED_ERROR_CODE, error: "reset", retryAfterMs: null },
    ]);
  });
});

describe("given a refused primary read with successful side reads", () => {
  /** @scenario "A refused transcript sign-in keeps side reads but records a failed run" */
  it("records one failed outcome with the progress and refusal instead of completing", async () => {
    const failure = {
      error: "Microsoft refused the application's credentials (HTTP 400)",
      errorCode: PULL_REFUSED_ERROR_CODE,
    };
    const { service, outcome } = pullService(async () => ({
      nextCursor: "side-progress",
      eventCount: 1,
      errorCount: 1,
      unreadPage: true,
      readThroughAt: null,
      failure,
    }));
    await service.execute({ tenantId: "project-1", attempt: 1, pull: pull() });

    expect(outcome.failedCalls).toEqual([
      expect.objectContaining({
        ...failure,
        nextCursor: "side-progress",
        eventCount: 1,
        errorCount: 1,
        retryable: false,
      }),
    ]);
    expect(outcome.completedCalls).toEqual([]);
  });

  it("still completes an unread page result without an explicit failure", async () => {
    const { service, outcome } = pullService(async () => ({
      nextCursor: "partial-progress",
      eventCount: 1,
      errorCount: 1,
      unreadPage: true,
    }));
    await service.execute({ tenantId: "project-1", attempt: 1, pull: pull() });

    expect(outcome.completedCalls).toEqual([
      expect.objectContaining({ unreadPage: true, nextCursor: "partial-progress" }),
    ]);
    expect(outcome.failedCalls).toEqual([]);
  });
});

describe("given a scheduled source of an organization nobody stands in", () => {
  /** @scenario "A suspended organization's connections pull nothing" */
  it("asks the provider nothing and only frees the run, then pulls once somebody stands", async () => {
    let stands = false;
    let asked = 0;
    const { service, outcome } = pullService(
      async () => {
        asked += 1;
        return { nextCursor: "c2", eventCount: 1 };
      },
      async () => stands,
    );
    const run = { tenantId: "project-1", attempt: 1, pull: pull({ abandonedRunId: "run-1" }) };

    await service.execute(run);

    expect(asked).toBe(0);
    // The run it replaces is still recorded as abandoned, or its loss would show nowhere.
    expect(outcome.failedCalls).toMatchObject([
      { runId: "run-1", errorCode: "run_abandoned", replacedByRunId: "run-2" },
    ]);
    expect(outcome.completedCalls).toEqual([]);
    expect(outcome.skippedCalls).toEqual([
      {
        tenantId: "project-1",
        occurredAt: 7_000,
        sourceId: "source-1",
        runId: "run-2",
        scheduledFor: 5_000,
      },
    ]);

    stands = true;
    await service.execute(run);

    expect(asked).toBe(1);
    expect(outcome.completedCalls).toMatchObject([{ runId: "run-2" }]);
  });
});

describe("given an organization whose standing cannot be read", () => {
  /** @scenario "A connection whose organization's standing cannot be read settles its run" */
  it("retries without asking the provider, then records the failure on the last attempt", async () => {
    const unreadable = new Error("standing unreadable");
    let asked = 0;
    const { service, outcome } = pullService(
      async () => {
        asked += 1;
        return { nextCursor: "c2", eventCount: 1 };
      },
      () => Promise.reject(unreadable),
    );
    const execute = (attempt: number) =>
      service.execute({ tenantId: "project-1", attempt, pull: pull() });

    await expect(execute(INGESTION_PULL_MAX_ATTEMPTS - 1)).rejects.toBe(unreadable);
    expect(outcome.failedCalls).toEqual([]);

    await execute(INGESTION_PULL_MAX_ATTEMPTS);

    expect(outcome.failedCalls).toMatchObject([
      { runId: "run-2", errorCode: PULL_FAILED_ERROR_CODE, retryable: false },
    ]);
    expect(outcome.skippedCalls).toEqual([]);
    expect(asked).toBe(0);
  });
});

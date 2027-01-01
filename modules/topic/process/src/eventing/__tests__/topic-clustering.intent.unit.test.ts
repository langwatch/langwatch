import type { IntentContext } from "@langwatch/eventing";
import { ModelNotConfiguredError } from "@langwatch/model-provider-contract";
import { ClusteringTopicsNotStoredError } from "@langwatch/topic-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTopicClusteringRunHandler,
  TOPIC_CLUSTERING_MAX_ATTEMPTS,
  type TopicClusteringDispatchDeps,
  type TopicClusteringRunIntent,
} from "../topic-clustering.intent.ts";

function makePayload(overrides: Partial<TopicClusteringRunIntent> = {}): TopicClusteringRunIntent {
  return { runId: "20260717", page: 1, searchAfter: null, ...overrides };
}

function makeContext(overrides: Partial<IntentContext> = {}): IntentContext {
  return {
    processName: "topicClustering",
    projectId: "project-1",
    processKey: "project-1",
    tenantId: "project-1",
    messageKey: "process:project-1:run:20260717:page-1",
    attempt: 1,
    ...overrides,
  };
}

function makeCommands() {
  return {
    recordClusteringRunStarted: vi.fn().mockResolvedValue(undefined),
    recordClusteringRunCompleted: vi.fn().mockResolvedValue(undefined),
    recordClusteringRunFailed: vi.fn().mockResolvedValue(undefined),
  };
}

function makeMetrics() {
  return {
    incrementPageTotal: vi.fn(),
    observePageDuration: vi.fn(),
  };
}

/**
 * The classifier is an injected port (the taxonomy lives with the clustering
 * execution). These stubs stand in for the production classifier's verdicts;
 * that classifier has its own unit tests where it lives.
 */
const classifyAsInternal: TopicClusteringDispatchDeps["classifyError"] = () => ({
  code: "internal",
  isUserActionable: false,
});

function makeDeps(overrides: {
  runClusteringPage: TopicClusteringDispatchDeps["runPort"]["runClusteringPage"];
  commands: ReturnType<typeof makeCommands>;
  classifyError?: TopicClusteringDispatchDeps["classifyError"];
  metrics?: ReturnType<typeof makeMetrics>;
  clock?: () => number;
  mayRunScheduledWork?: TopicClusteringDispatchDeps["mayRunScheduledWork"];
}): TopicClusteringDispatchDeps {
  return {
    runPort: { runClusteringPage: overrides.runClusteringPage },
    commands: overrides.commands,
    classifyError: overrides.classifyError ?? classifyAsInternal,
    metrics: overrides.metrics ?? makeMetrics(),
    mayRunScheduledWork: overrides.mayRunScheduledWork ?? (async () => true),
    ...(overrides.clock ? { clock: overrides.clock } : {}),
  };
}

describe("createTopicClusteringRunHandler", () => {
  describe("when nobody in the project's organization stands", () => {
    /** @scenario "A project whose organization nobody stands in clusters nothing" */
    it.each([
      ["first page", {}],
      ["continuation page", { page: 2, searchAfter: [9_999, "trace-x"] as [number, string] }],
    ])("runs no %s and ends the run as skipped", async (_page, overrides) => {
      const commands = makeCommands();
      const runClusteringPage = vi.fn();
      const mayRunScheduledWork = vi.fn(async () => false);
      const run = createTopicClusteringRunHandler(
        makeDeps({ runClusteringPage, commands, mayRunScheduledWork }),
      );

      await run(makePayload(overrides), makeContext());

      expect(mayRunScheduledWork).toHaveBeenCalledWith({ projectId: "project-1" });
      expect(runClusteringPage).not.toHaveBeenCalled();
      expect(commands.recordClusteringRunStarted).not.toHaveBeenCalled();
      expect(commands.recordClusteringRunFailed).not.toHaveBeenCalled();
      expect(commands.recordClusteringRunCompleted).toHaveBeenCalledTimes(1);
      const [completed] = commands.recordClusteringRunCompleted.mock.calls[0] ?? [];
      expect(completed).toMatchObject({
        tracesProcessed: 0,
        skippedReason: "organization_suspended",
      });
      expect(completed).not.toHaveProperty("nextSearchAfter");
    });

    /** @scenario "A skipped run that cannot be recorded is retried" */
    it("fails the dispatch when ending the run as skipped cannot be recorded", async () => {
      const commands = makeCommands();
      const unrecorded = new Error("event log unavailable");
      commands.recordClusteringRunCompleted.mockRejectedValue(unrecorded);
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn(),
          commands,
          mayRunScheduledWork: async () => false,
        }),
      );

      await expect(run(makePayload(), makeContext())).rejects.toBe(unrecorded);
    });

    /** @scenario "A clustering page waits when the organization's standing cannot be read" */
    it("runs no page and fails the dispatch when the standing cannot be read", async () => {
      const unreadable = new Error("standing unreadable");
      const runClusteringPage = vi.fn();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage,
          commands: makeCommands(),
          mayRunScheduledWork: () => Promise.reject(unreadable),
        }),
      );

      await expect(run(makePayload(), makeContext())).rejects.toBe(unreadable);
      expect(runClusteringPage).not.toHaveBeenCalled();
    });

    /** @scenario "A clustering run fails when the standing stays unreadable to the last attempt" */
    it("records the failed run on the last attempt, which frees its slot", async () => {
      const commands = makeCommands();
      const runClusteringPage = vi.fn();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage,
          commands,
          mayRunScheduledWork: () => Promise.reject(new Error("standing unreadable")),
        }),
      );

      await run(makePayload(), makeContext({ attempt: TOPIC_CLUSTERING_MAX_ATTEMPTS }));

      expect(runClusteringPage).not.toHaveBeenCalled();
      expect(commands.recordClusteringRunFailed).toHaveBeenCalledTimes(1);
      expect(commands.recordClusteringRunFailed.mock.calls[0]?.[0]).toMatchObject({
        runId: makePayload().runId,
        errorCode: "internal",
      });
    });
  });

  describe("when a page begins", () => {
    it("announces the run before doing the work", async () => {
      const commands = makeCommands();
      const order: string[] = [];
      commands.recordClusteringRunStarted.mockImplementation(async () => {
        order.push("started");
      });
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockImplementation(async () => {
            order.push("clustered");
            return {
              mode: "incremental" as const,
              tracesProcessed: 10,
              topicsCount: 1,
              subtopicsCount: 1,
            };
          }),
          commands,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext());

      expect(commands.recordClusteringRunStarted).toHaveBeenCalledWith({
        tenantId: "project-1",
        occurredAt: 999,
        runId: "20260717",
        page: 1,
      });
      // Announcing after the fact would leave the whole page — minutes of
      // clustering — invisible, which is the window the badge exists for.
      expect(order).toEqual(["started", "clustered"]);
    });

    it("still clusters when the announcement cannot be recorded", async () => {
      const commands = makeCommands();
      commands.recordClusteringRunStarted.mockRejectedValue(new Error("event store unavailable"));
      const runClusteringPage = vi.fn().mockResolvedValue({
        mode: "incremental",
        tracesProcessed: 10,
        topicsCount: 1,
        subtopicsCount: 1,
      });
      const run = createTopicClusteringRunHandler(
        makeDeps({ runClusteringPage, commands, clock: () => 999 }),
      );

      await run(makePayload(), makeContext());

      // A status announcement must never cost the run it announces.
      expect(runClusteringPage).toHaveBeenCalledTimes(1);
      expect(commands.recordClusteringRunCompleted).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a clustering page succeeds", () => {
    it("records the completed outcome with the page facts", async () => {
      const commands = makeCommands();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockResolvedValue({
            mode: "incremental",
            tracesProcessed: 250,
            topicsCount: 8,
            subtopicsCount: 20,
            nextSearchAfter: [123, "trace-a"],
          }),
          commands,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext());

      expect(commands.recordClusteringRunCompleted).toHaveBeenCalledWith({
        tenantId: "project-1",
        occurredAt: 999,
        runId: "20260717",
        page: 1,
        mode: "incremental",
        tracesProcessed: 250,
        topicsCount: 8,
        subtopicsCount: 20,
        nextSearchAfter: [123, "trace-a"],
      });
      expect(commands.recordClusteringRunFailed).not.toHaveBeenCalled();
    });
  });

  describe("when a later page of a run that recorded topics is dispatched", () => {
    /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
    it("hands the recording page's request time and recorded marker to the runner", async () => {
      const runClusteringPage = vi.fn().mockResolvedValue({
        mode: "incremental",
        tracesProcessed: 1,
        topicsCount: 0,
        subtopicsCount: 0,
      });
      const run = createTopicClusteringRunHandler(
        makeDeps({ runClusteringPage, commands: makeCommands() }),
      );

      await run(
        makePayload({ page: 2, topicsRecorded: true, recordedSinceMs: 1_700_000_000_000 }),
        makeContext(),
      );

      expect(runClusteringPage).toHaveBeenCalledWith(
        expect.objectContaining({
          page: 2,
          topicsRecorded: true,
          recordedSinceMs: 1_700_000_000_000,
        }),
      );
    });
  });

  describe("when a page is skipped by a gate", () => {
    it("forwards the skip reason on the completed outcome", async () => {
      const commands = makeCommands();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockResolvedValue({
            mode: "batch",
            tracesProcessed: 0,
            topicsCount: 0,
            subtopicsCount: 0,
            skippedReason: "recently_clustered",
          }),
          commands,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext());

      expect(commands.recordClusteringRunCompleted).toHaveBeenCalledWith(
        expect.objectContaining({ skippedReason: "recently_clustered" }),
      );
    });
  });

  describe("when the page succeeds but recording its outcome fails", () => {
    it("does not rethrow, so the outbox cannot re-run the expensive page", async () => {
      const commands = makeCommands();
      commands.recordClusteringRunCompleted.mockRejectedValue(
        new Error("clickhouse append failed"),
      );
      const runClusteringPage = vi.fn().mockResolvedValue({
        mode: "batch",
        tracesProcessed: 2_000,
        topicsCount: 8,
        subtopicsCount: 20,
        nextSearchAfter: [123, "trace-a"],
      });
      const run = createTopicClusteringRunHandler(
        makeDeps({ runClusteringPage, commands, clock: () => 999 }),
      );

      await expect(run(makePayload(), makeContext())).resolves.toBeUndefined();

      expect(runClusteringPage).toHaveBeenCalledTimes(1);
      // Recording the run as failed would be a lie — the clustering worked.
      expect(commands.recordClusteringRunFailed).not.toHaveBeenCalled();
    });
  });

  describe("when clustering fails below the attempt cap", () => {
    it("rethrows so the outbox retries and records nothing", async () => {
      const commands = makeCommands();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockRejectedValue(new Error("langevals unavailable")),
          commands,
        }),
      );

      await expect(run(makePayload(), makeContext({ attempt: 2 }))).rejects.toThrow(
        "langevals unavailable",
      );

      expect(commands.recordClusteringRunFailed).not.toHaveBeenCalled();
      expect(commands.recordClusteringRunCompleted).not.toHaveBeenCalled();
    });
  });

  describe("when the run's topics are not stored yet", () => {
    /** @scenario "A worker backlog that delays storing the run's topics does not end the run" */
    it("rethrows on the last attempt too and records no failed run", async () => {
      const commands = makeCommands();
      const waiting = new ClusteringTopicsNotStoredError("not stored yet");
      const run = createTopicClusteringRunHandler(
        makeDeps({ runClusteringPage: vi.fn().mockRejectedValue(waiting), commands }),
      );

      await expect(
        run(makePayload({ page: 2 }), makeContext({ attempt: TOPIC_CLUSTERING_MAX_ATTEMPTS })),
      ).rejects.toBe(waiting);
      expect(commands.recordClusteringRunFailed).not.toHaveBeenCalled();
    });
  });

  describe("when clustering fails for a reason only the customer can fix", () => {
    /** @scenario A failure only the customer can fix is recorded without burning retries */
    it("records run_failed on the first attempt instead of retrying", async () => {
      const commands = makeCommands();
      const runClusteringPage = vi.fn().mockRejectedValue(
        new ModelNotConfiguredError({
          featureKey: "analytics.topic_clustering_llm",
          role: "FAST",
          featureDisplayName: "Topic clustering",
          projectId: "project-1",
        }),
      );
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage,
          commands,
          classifyError: () => ({
            code: "model_not_configured",
            isUserActionable: true,
          }),
          clock: () => 999,
        }),
      );

      // Resolving rather than throwing is what tells the outbox the intent is
      // finished: a throw here is what would buy the two extra attempts.
      await expect(run(makePayload(), makeContext({ attempt: 1 }))).resolves.toBeUndefined();

      expect(runClusteringPage).toHaveBeenCalledTimes(1);
      expect(commands.recordClusteringRunFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: "model_not_configured",
          isUserActionable: true,
        }),
      );
    });
  });

  describe("when clustering fails on the final attempt", () => {
    /** @scenario A failing clustering effect retries then records a visible failure */
    it("records a durable run_failed with the classifier's verdict", async () => {
      const commands = makeCommands();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockRejectedValue(new Error("langevals unavailable")),
          commands,
          classifyError: () => ({
            code: "clustering_service",
            isUserActionable: false,
          }),
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext({ attempt: 3 }));

      expect(commands.recordClusteringRunFailed).toHaveBeenCalledWith({
        tenantId: "project-1",
        occurredAt: 999,
        runId: "20260717",
        page: 1,
        error: "langevals unavailable",
        errorCode: "clustering_service",
        isUserActionable: false,
      });
    });

    it("forwards a user-actionable classification to the failure record", async () => {
      const commands = makeCommands();
      const misconfigured = new Error("no model configured for topic clustering");
      const classifyError = vi.fn().mockReturnValue({
        code: "model_not_configured",
        isUserActionable: true,
      });
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockRejectedValue(misconfigured),
          commands,
          classifyError,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext({ attempt: 3 }));

      expect(classifyError).toHaveBeenCalledWith(misconfigured);
      expect(commands.recordClusteringRunFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: "model_not_configured",
          isUserActionable: true,
        }),
      );
    });

    /**
     * An error we did not raise ourselves must never be reported as the
     * customer's configuration being wrong, however much its text reads like
     * it — the handler takes the classifier's "internal" verdict as-is.
     */
    it("never blames the customer for an error the classifier cannot attribute", async () => {
      const commands = makeCommands();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi
            .fn()
            .mockRejectedValue(new Error("Code: 499. DB::Exception: 403 Forbidden (S3Error)")),
          commands,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext({ attempt: 3 }));

      expect(commands.recordClusteringRunFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: "internal",
          isUserActionable: false,
        }),
      );
    });

    /**
     * The WORST case — the page failed AND we could not say so — must never
     * lose the record: the outbox would mark the message dead with no
     * run_failed ever written.
     */
    describe("when recording the failure itself fails", () => {
      let commands: ReturnType<typeof makeCommands>;
      let runClusteringPage = vi.fn().mockRejectedValue(new Error("langevals unavailable"));
      let run: ReturnType<typeof createTopicClusteringRunHandler>;

      beforeEach(() => {
        commands = makeCommands();
        commands.recordClusteringRunFailed.mockRejectedValue(new Error("clickhouse append failed"));
        runClusteringPage = vi.fn().mockRejectedValue(new Error("langevals unavailable"));
        run = createTopicClusteringRunHandler(
          makeDeps({ runClusteringPage, commands, clock: () => 999 }),
        );
      });

      it("does not rethrow, so the outbox cannot retire the message without a recorded outcome", async () => {
        await expect(run(makePayload(), makeContext({ attempt: 3 }))).resolves.toBeUndefined();
      });

      it("does not retry the page that already exhausted every attempt", async () => {
        await run(makePayload(), makeContext({ attempt: 3 }));

        expect(runClusteringPage).toHaveBeenCalledTimes(1);
        expect(commands.recordClusteringRunCompleted).not.toHaveBeenCalled();
      });
    });
  });
});

describe("run outcome metrics (ADR-054)", () => {
  describe("when the final attempt fails", () => {
    it("counts a failed_final page so the alert rule has a signal", async () => {
      const metrics = makeMetrics();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockRejectedValue(new Error("down")),
          commands: makeCommands(),
          metrics,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext({ attempt: 3 }));

      expect(metrics.incrementPageTotal).toHaveBeenCalledWith({
        outcome: "failed_final",
      });
    });

    it("counts a retryable failure as failed_retryable, never failed_final", async () => {
      const metrics = makeMetrics();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockRejectedValue(new Error("down")),
          commands: makeCommands(),
          metrics,
        }),
      );

      await expect(run(makePayload(), makeContext({ attempt: 1 }))).rejects.toThrow("down");

      expect(metrics.incrementPageTotal).toHaveBeenCalledWith({
        outcome: "failed_retryable",
      });
      expect(metrics.incrementPageTotal).not.toHaveBeenCalledWith({
        outcome: "failed_final",
      });
    });
  });

  describe("when the failure is the customer's to fix", () => {
    it("counts a failed_customer page, keeping failed_final an internal-fault signal", async () => {
      const metrics = makeMetrics();
      const commands = makeCommands();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockRejectedValue(
            new ModelNotConfiguredError({
              featureKey: "analytics.topic_clustering_llm",
              role: "FAST",
              featureDisplayName: "Topic clustering",
              projectId: "project-1",
            }),
          ),
          commands,
          classifyError: () => ({
            code: "model_not_configured",
            isUserActionable: true,
          }),
          metrics,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext({ attempt: 1 }));

      expect(metrics.incrementPageTotal).toHaveBeenCalledWith({
        outcome: "failed_customer",
      });
      expect(metrics.incrementPageTotal).not.toHaveBeenCalledWith({
        outcome: "failed_final",
      });
    });
  });

  describe("when a gate skips the page", () => {
    it("counts it as skipped, never as a failure", async () => {
      const metrics = makeMetrics();
      const run = createTopicClusteringRunHandler(
        makeDeps({
          runClusteringPage: vi.fn().mockResolvedValue({
            mode: "batch",
            tracesProcessed: 0,
            topicsCount: 0,
            subtopicsCount: 0,
            skippedReason: "recently_clustered",
          }),
          commands: makeCommands(),
          metrics,
          clock: () => 999,
        }),
      );

      await run(makePayload(), makeContext());

      expect(metrics.incrementPageTotal).toHaveBeenCalledWith({ outcome: "skipped" });
      expect(metrics.incrementPageTotal).not.toHaveBeenCalledWith({
        outcome: "failed_final",
      });
      expect(metrics.observePageDuration).toHaveBeenCalledWith({
        mode: "batch",
        durationMs: 0,
      });
    });
  });
});

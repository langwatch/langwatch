/** Spec: specs/trace/trace-evaluation-analytics.feature */
import { ProjectNotFoundError } from "@langwatch/authorization";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  EVALUATION_OUTCOME_TEXT_MAX_LENGTH,
  type RecordEvaluationOutcomeCommandData,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProofAuthorizer } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { MemoryTraceEvaluationRunsChannel } from "../../channels/memory/memory.trace-evaluation-runs.channel.ts";
import { createTestRuntime } from "../../eventing/__tests__/trace-summary-test.fixtures.ts";
import {
  TRACE_ANALYTICS_PROJECTION_VERSION_LATEST,
  TraceAnalyticsFoldProjection,
} from "../../eventing/trace-derived.projection.ts";
import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { MemoryTraceAnalyticsRepository } from "../../repositories/memory/memory.trace-analytics-projection.repository.ts";
import {
  boundedOutcomeCommand,
  EVALUATED_TRACE_WAIT_MS,
  EVALUATION_RUN_WAIT_MS,
  EVALUATION_CLOCK_SKEW_MS,
  LIVE_ROW_LOOKBACK_MS,
} from "../../rules/trace-evaluation-analytics.rules.ts";
import { TraceAnchorService } from "../trace-anchor.service.ts";
import {
  EvaluatedTraceNotYetStoredError,
  TraceEvaluationOutcomeService,
} from "../trace-evaluation-outcome.service.ts";
import {
  type EvaluationOutcomesBackfillReport,
  evaluationOutcomesBackfillReportSchema,
  TraceEvaluationOutcomesMigrationService,
} from "../trace-evaluation-outcomes-migration.service.ts";
import type { TraceProcessingCommandsService } from "../trace-processing-commands.service.ts";

const TENANT = "tenant-outcomes";
const TRACE_ID = "trace-outcomes";
const TRACE_ANCHOR_MS = 1_760_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const EVALUATED_AT = TRACE_ANCHOR_MS + 3 * DAY_MS;

const projection = TraceAnalyticsFoldProjection.create({
  store: { store: async () => {}, get: async () => ({ kind: "empty" as const }) },
  traceCanonicalisation: TraceCanonicalisationService.create(),
  runtime: createTestRuntime(),
});

function run(over: Partial<EvaluationRunData> = {}): EvaluationRunData {
  return {
    evaluationId: "evaluation-1",
    evaluatorId: "evaluator-1",
    evaluatorType: "langevals/faithfulness",
    evaluatorName: "Faithfulness",
    traceId: TRACE_ID,
    isGuardrail: true,
    status: "processed",
    score: 1,
    passed: true,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: EVALUATED_AT,
    updatedAt: EVALUATED_AT,
    LastEventOccurredAt: EVALUATED_AT,
    archivedAt: null,
    scheduledAt: EVALUATED_AT,
    startedAt: EVALUATED_AT,
    completedAt: EVALUATED_AT,
    costId: null,
    ...over,
  };
}

/** A stored trace, evaluation's runs as scripted, and every outcome the service records. */
async function compose({
  now,
  storedTraceId = TRACE_ID,
}: { now?: () => number; storedTraceId?: string } = {}) {
  const traces = MemoryTraceAnalyticsRepository.create();
  await traces.upsert({
    row: TraceAnalyticsFoldProjection.projectAnalyticsStateToRow({
      state: {
        ...projection.init(),
        traceId: storedTraceId,
        spanCount: 1,
        storageAnchorMs: TRACE_ANCHOR_MS,
        occurredAt: TRACE_ANCHOR_MS,
        createdAt: TRACE_ANCHOR_MS,
      },
      tenantId: TENANT,
      version: TRACE_ANALYTICS_PROJECTION_VERSION_LATEST,
    }),
    retentionDays: 90,
    appliedEventIds: [],
  });
  const evaluations = MemoryTraceEvaluationRunsChannel.create();
  const recorded: RecordEvaluationOutcomeCommandData[] = [];
  const sends: number[] = [];
  const logger = { warn: vi.fn() };
  const anchors = TraceAnchorService.create({ traces, authorize: ownProofAuthorizer });
  const outcomes = TraceEvaluationOutcomeService.create({
    evaluations,
    anchors,
    commands: createApiFixture<TraceProcessingCommandsService>({
      recordEvaluationOutcomes: async (data) => {
        sends.push(data.length);
        recorded.push(...data);
      },
    }),
    logger,
    ...(now ? { now } : {}),
  });
  return { evaluations, recorded, sends, outcomes, anchors, logger };
}

const event = (eventId: string) => ({
  tenantId: TENANT,
  aggregateId: "evaluation-1",
  occurredAt: EVALUATED_AT,
  createdAt: EVALUATED_AT,
  eventId,
});

describe("TraceEvaluationOutcomeService", () => {
  describe("given a stored trace and a reported evaluation of it", () => {
    /** @scenario "An evaluation's outcome is recorded on its trace" */
    it("records the outcome on the trace, stamped with the trace's OccurredAt", async () => {
      const { outcomes, recorded } = await compose();

      await outcomes.recordReported({
        data: {
          evaluationId: "evaluation-1",
          evaluatorName: "Toxicity",
          traceId: TRACE_ID,
          isGuardrail: false,
          status: "error",
          passed: true,
          label: "toxic",
        },
        context: event("evaluation-event-9"),
      });

      expect(recorded).toEqual([
        {
          tenantId: TENANT,
          traceId: TRACE_ID,
          occurredAt: TRACE_ANCHOR_MS,
          idempotencyKey: `${TENANT}:${TRACE_ID}:evaluation-outcome:evaluation-event-9`,
          evaluationId: "evaluation-1",
          evaluatorName: "Toxicity",
          isGuardrail: false,
          status: "error",
          // An errored run's verdict never reaches analytics.
          passed: null,
          label: "toxic",
          evaluationOccurredAt: EVALUATED_AT,
          sourceEventId: "evaluation-event-9",
        },
      ]);
    });
  });

  describe("given an evaluation run on a stored trace that has just completed", () => {
    /** @scenario "A completed evaluation takes its identity from evaluation's run" */
    it("takes the evaluator name and guardrail flag from the run", async () => {
      const { outcomes, recorded, evaluations } = await compose();
      evaluations.runs.set(`${TENANT}:evaluation-1`, run());

      await outcomes.recordCompleted({
        data: { evaluationId: "evaluation-1", status: "processed", passed: false, label: null },
        context: event("evaluation-event-3"),
      });

      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        evaluatorName: "Faithfulness",
        isGuardrail: true,
        passed: false,
        occurredAt: TRACE_ANCHOR_MS,
      });
    });
  });

  describe("given a completed evaluation whose run evaluation has not written yet", () => {
    const completed = {
      data: {
        evaluationId: "evaluation-1",
        status: "processed" as const,
        passed: true,
        label: null,
      },
      context: event("evaluation-event-6"),
    };

    /** @scenario "A completed evaluation whose run is not readable yet waits for it" */
    it("waits for the run without failing, looking again within seconds while it is fresh", async () => {
      const { outcomes, recorded } = await compose({ now: () => EVALUATED_AT + 2_000 });

      await expect(outcomes.recordCompleted(completed)).rejects.toMatchObject({
        name: "EvaluationRunNotYetReadableError",
        retryable: true,
        waiting: true,
        retryAfterMs: 5_000,
      });
      expect(recorded).toEqual([]);
    });

    /** @scenario "A completed evaluation whose run is not readable yet waits for it" */
    it("looks again a minute later once it has waited a minute", async () => {
      const { outcomes } = await compose({ now: () => EVALUATED_AT + 2 * 60_000 });

      await expect(outcomes.recordCompleted(completed)).rejects.toMatchObject({
        waiting: true,
        retryAfterMs: 60_000,
      });
    });

    /** @scenario "A completed evaluation whose run is still not readable after the wait fails its delivery" */
    it("fails as an ordinary retry past the wait, so the job ends dead-lettered, never dropped", async () => {
      const { outcomes } = await compose({ now: () => EVALUATED_AT + EVALUATION_RUN_WAIT_MS + 1 });

      const error: unknown = await outcomes.recordCompleted(completed).catch((caught) => caught);

      expect(error).toMatchObject({ name: "EvaluationRunNotYetReadableError", waiting: false });
      expect(error).not.toHaveProperty("retryAfterMs", expect.any(Number));
    });
  });

  describe("given a reported evaluation with an outsized name and label and a clock far ahead", () => {
    const reported = (occurredAt: number) => ({
      data: {
        evaluationId: "evaluation-1",
        evaluatorName: "n".repeat(EVALUATION_OUTCOME_TEXT_MAX_LENGTH + 50),
        traceId: TRACE_ID,
        isGuardrail: false,
        status: "processed" as const,
        passed: true,
        label: "l".repeat(EVALUATION_OUTCOME_TEXT_MAX_LENGTH + 1),
      },
      context: { ...event("evaluation-event-5"), occurredAt },
    });

    /** @scenario "An outsized evaluator name and label are truncated" */
    it("truncates the name and label to the contract's maximum", async () => {
      const { outcomes, recorded } = await compose({ now: () => EVALUATED_AT });

      await outcomes.recordReported(reported(EVALUATED_AT));

      expect(recorded[0]?.evaluatorName).toHaveLength(EVALUATION_OUTCOME_TEXT_MAX_LENGTH);
      expect(recorded[0]?.label).toHaveLength(EVALUATION_OUTCOME_TEXT_MAX_LENGTH);
      expect(recorded[0]?.label?.endsWith("\u2026")).toBe(true);
    });

    /** @scenario "An evaluation time far from its trace is clamped" */
    it("clamps an evaluation time past now plus the clock skew to that bound", async () => {
      const { outcomes, recorded } = await compose({ now: () => EVALUATED_AT });

      await outcomes.recordReported(reported(EVALUATED_AT + 12 * 60 * 60 * 1000));

      expect(recorded[0]?.evaluationOccurredAt).toBe(EVALUATED_AT + EVALUATION_CLOCK_SKEW_MS);
    });

    /** @scenario "An evaluation time far from its trace is clamped" */
    it("clamps an evaluation time far before its trace to the live-row lookback", () => {
      // The live lookup finds no trace a day past its evaluation, so only the rule sets this bound.
      const bounded = boundedOutcomeCommand({
        command: {
          tenantId: TENANT,
          traceId: TRACE_ID,
          occurredAt: TRACE_ANCHOR_MS,
          idempotencyKey: "key",
          evaluationId: "evaluation-1",
          evaluatorName: "Toxicity",
          isGuardrail: false,
          status: "processed",
          passed: true,
          label: null,
          evaluationOccurredAt: TRACE_ANCHOR_MS - 10 * DAY_MS,
          sourceEventId: "evaluation-event-5",
        },
        nowMs: EVALUATED_AT,
      });

      expect(bounded.evaluationOccurredAt).toBe(TRACE_ANCHOR_MS - LIVE_ROW_LOOKBACK_MS);
    });
  });

  describe("given an evaluation whose trace is not stored", () => {
    const unstored = {
      data: {
        evaluationId: "evaluation-2",
        evaluatorName: "Toxicity",
        traceId: "trace-never-stored",
        isGuardrail: false,
        status: "processed" as const,
        passed: true,
        label: null,
      },
      context: event("evaluation-event-4"),
    };

    describe("when it was appended within the wait", () => {
      /** @scenario "An evaluation of a trace not stored yet is retried within the wait" */
      it("records nothing and fails the delivery so the queue retries it", async () => {
        const { outcomes, recorded, logger } = await compose({
          now: () => EVALUATED_AT + EVALUATED_TRACE_WAIT_MS,
        });

        await expect(outcomes.recordReported(unstored)).rejects.toThrow(
          EvaluatedTraceNotYetStoredError,
        );

        expect(recorded).toEqual([]);
        expect(logger.warn).not.toHaveBeenCalled();
      });

      /** @scenario "An evaluation of a trace not stored yet is retried within the wait" */
      it("marks the retry a planned wait, so it spends no attempt and counts no failure", async () => {
        const { outcomes } = await compose({ now: () => EVALUATED_AT + 5_000 });

        await expect(outcomes.recordReported(unstored)).rejects.toMatchObject({
          retryable: true,
          waiting: true,
        });
      });

      /** @scenario "An evaluation of a trace not stored yet looks again a minute later, then every quarter hour" */
      it("names a minute's wait when the evaluation is fresh", async () => {
        const { outcomes } = await compose({ now: () => EVALUATED_AT + 5_000 });

        await expect(outcomes.recordReported(unstored)).rejects.toMatchObject({
          name: "EvaluatedTraceNotYetStoredError",
          retryable: true,
          retryAfterMs: 60_000,
        });
      });

      /** @scenario "An evaluation of a trace not stored yet looks again a minute later, then every quarter hour" */
      it("names a quarter hour's wait once the evaluation has waited a minute", async () => {
        const { outcomes } = await compose({ now: () => EVALUATED_AT + 2 * 60_000 });

        await expect(outcomes.recordReported(unstored)).rejects.toMatchObject({
          retryAfterMs: 15 * 60_000,
        });
      });
    });

    describe("when it was appended longer ago than the wait", () => {
      /** @scenario "An evaluation of a trace still not stored after the wait records nothing" */
      it("records nothing and says so", async () => {
        const { outcomes, recorded, logger } = await compose({
          now: () => EVALUATED_AT + EVALUATED_TRACE_WAIT_MS + 1,
        });

        await outcomes.recordReported(unstored);

        expect(recorded).toEqual([]);
        expect(logger.warn).toHaveBeenCalledTimes(1);
      });
    });
  });
});

describe("TraceEvaluationOutcomeService given a batch of reported evaluations", () => {
  const reported = ({
    evaluationId,
    traceId,
    eventId,
  }: {
    evaluationId: string;
    traceId: string;
    eventId: string;
  }) => ({
    data: {
      evaluationId,
      evaluatorName: "Toxicity",
      traceId,
      isGuardrail: false,
      status: "processed" as const,
      passed: true,
      label: null,
    },
    context: { ...event(eventId), aggregateId: evaluationId },
  });

  /** @scenario "A trace's backed-up evaluation outcomes are recorded in one send" */
  it("reads the trace once and records every outcome in one send", async () => {
    const { outcomes, recorded, sends, anchors } = await compose();
    const traceAnchors = vi.spyOn(anchors, "traceAnchors");

    await outcomes.recordReportedBatch([
      reported({ evaluationId: "evaluation-1", traceId: TRACE_ID, eventId: "event-1" }),
      reported({ evaluationId: "evaluation-2", traceId: TRACE_ID, eventId: "event-2" }),
    ]);

    expect(traceAnchors).toHaveBeenCalledTimes(1);
    expect(sends).toEqual([2]);
    expect(
      recorded.map((each) => [each.evaluationId, each.occurredAt, each.idempotencyKey]),
    ).toEqual([
      ["evaluation-1", TRACE_ANCHOR_MS, `${TENANT}:${TRACE_ID}:evaluation-outcome:event-1`],
      ["evaluation-2", TRACE_ANCHOR_MS, `${TENANT}:${TRACE_ID}:evaluation-outcome:event-2`],
    ]);
  });

  /** @scenario "A trace not stored yet does not hold back the outcomes of a stored one in its batch" */
  it("records the stored trace's outcome, then fails for the waiting one with the shortest wait", async () => {
    const { outcomes, recorded, logger } = await compose({ now: () => EVALUATED_AT + 5_000 });

    await expect(
      outcomes.recordReportedBatch([
        reported({ evaluationId: "evaluation-1", traceId: "trace-not-yet", eventId: "event-1" }),
        reported({ evaluationId: "evaluation-2", traceId: TRACE_ID, eventId: "event-2" }),
      ]),
    ).rejects.toMatchObject({ name: "EvaluatedTraceNotYetStoredError", retryAfterMs: 60_000 });

    expect(recorded.map((each) => each.evaluationId)).toEqual(["evaluation-2"]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  /** @scenario "A trace not stored yet does not hold back the outcomes of a stored one in its batch" */
  it("records the same outcome under the same key when the retried batch finds the trace", async () => {
    const { outcomes, recorded } = await compose({ now: () => EVALUATED_AT + 5_000 });
    const batch = [
      reported({ evaluationId: "evaluation-1", traceId: "trace-not-yet", eventId: "event-1" }),
      reported({ evaluationId: "evaluation-2", traceId: TRACE_ID, eventId: "event-2" }),
    ];

    await expect(outcomes.recordReportedBatch(batch)).rejects.toThrow(
      EvaluatedTraceNotYetStoredError,
    );
    await expect(outcomes.recordReportedBatch(batch)).rejects.toThrow(
      EvaluatedTraceNotYetStoredError,
    );

    const keys = recorded.map((each) => each.idempotencyKey);
    expect(new Set(keys)).toEqual(new Set([`${TENANT}:${TRACE_ID}:evaluation-outcome:event-2`]));
  });

  describe("when one outcome was evaluated so long before its trace that it would not find it alone", () => {
    const early = {
      ...reported({ evaluationId: "evaluation-early", traceId: TRACE_ID, eventId: "event-early" }),
      context: {
        ...event("event-early"),
        aggregateId: "evaluation-early",
        occurredAt: TRACE_ANCHOR_MS - 2 * DAY_MS,
      },
    };
    const batch = [
      reported({ evaluationId: "evaluation-1", traceId: TRACE_ID, eventId: "event-1" }),
      early,
    ];

    /** @scenario "An outcome in a batch takes its trace's OccurredAt only within its own lookup range" */
    it("records the other outcome and makes the early one wait, as its own lookup would", async () => {
      const { outcomes, recorded } = await compose({ now: () => EVALUATED_AT + 5_000 });

      await expect(outcomes.recordReportedBatch(batch)).rejects.toMatchObject({
        name: "EvaluatedTraceNotYetStoredError",
        retryAfterMs: 60_000,
      });
      expect(recorded.map((each) => each.evaluationId)).toEqual(["evaluation-1"]);

      const alone = await compose({ now: () => EVALUATED_AT + 5_000 });
      await expect(alone.outcomes.recordReported(early)).rejects.toMatchObject({
        retryAfterMs: 60_000,
      });
      expect(alone.recorded).toEqual([]);
    });

    /** @scenario "An outcome in a batch takes its trace's OccurredAt only within its own lookup range" */
    it("skips the early one with a log line once its wait is over", async () => {
      const { outcomes, recorded, logger } = await compose({
        now: () => EVALUATED_AT + EVALUATED_TRACE_WAIT_MS + 1,
      });

      await outcomes.recordReportedBatch(batch);

      expect(recorded.map((each) => each.evaluationId)).toEqual(["evaluation-1"]);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  /** @scenario "An outcome in a batch takes its trace's OccurredAt only within its own lookup range" */
  it("reads the clock after the trace lookup returns", async () => {
    const order: string[] = [];
    const { outcomes, anchors } = await compose({
      now: () => {
        order.push("now");
        return EVALUATED_AT;
      },
    });
    const lookup = anchors.traceAnchors.bind(anchors);
    vi.spyOn(anchors, "traceAnchors").mockImplementation(async (input) => {
      const found = await lookup(input);
      order.push("anchors");
      return found;
    });

    await outcomes.recordReportedBatch([
      reported({ evaluationId: "evaluation-1", traceId: TRACE_ID, eventId: "event-1" }),
    ]);

    expect(order).toEqual(["anchors", "now"]);
  });

  /** @scenario "A trace's backed-up evaluation outcomes are recorded in one send" */
  it("sends nothing when no outcome in the batch names a trace", async () => {
    const { outcomes, sends, logger } = await compose();

    await outcomes.recordReportedBatch([
      reported({ evaluationId: "evaluation-1", traceId: "", eventId: "event-1" }),
    ]);

    expect(sends).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("TraceEvaluationOutcomeService given an evaluation naming no trace", () => {
  /** @scenario "An evaluation naming no trace is not retried" */
  it("completes a report with a blank trace id at once, logging the skip", async () => {
    const { outcomes, recorded, logger } = await compose({ now: () => EVALUATED_AT });

    await outcomes.recordReported({
      data: {
        evaluationId: "evaluation-3",
        evaluatorName: "Toxicity",
        traceId: "  ",
        isGuardrail: false,
        status: "processed",
        passed: true,
        label: null,
      },
      context: event("evaluation-event-6"),
    });

    expect(recorded).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("TraceEvaluationOutcomeService given an evaluation naming the all-zero trace", () => {
  const ALL_ZERO_TRACE_ID = "00000000000000000000000000000000";

  /** @scenario "An evaluation naming the all-zero trace looks for it once" */
  it("records the outcome when a trace is stored under the all-zero id", async () => {
    const { outcomes, recorded } = await compose({
      now: () => EVALUATED_AT,
      storedTraceId: ALL_ZERO_TRACE_ID,
    });

    await outcomes.recordReported({
      data: {
        evaluationId: "evaluation-3",
        evaluatorName: "Toxicity",
        traceId: ALL_ZERO_TRACE_ID,
        isGuardrail: false,
        status: "processed",
        passed: true,
        label: null,
      },
      context: event("evaluation-event-6"),
    });

    expect(recorded.map((each) => each.traceId)).toEqual([ALL_ZERO_TRACE_ID]);
  });

  /** @scenario "An evaluation naming the all-zero trace looks for it once" */
  it("completes at once and logs the skip when no such trace is stored", async () => {
    const { outcomes, recorded, evaluations, logger } = await compose({ now: () => EVALUATED_AT });
    evaluations.runs.set(`${TENANT}:evaluation-1`, run({ traceId: ALL_ZERO_TRACE_ID }));

    await outcomes.recordCompleted({
      data: { evaluationId: "evaluation-1", status: "processed", passed: true, label: null },
      context: event("evaluation-event-7"),
    });

    expect(recorded).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("TraceEvaluationOutcomesMigrationService", () => {
  describe("given a project with finished evaluations on stored traces", () => {
    /** @scenario "The backfill records each recent outcome on its trace once" */
    it("sends each outcome once, keyed by its evaluation id and stamped with its trace's OccurredAt", async () => {
      const { evaluations, anchors } = await compose();
      const sent: RecordEvaluationOutcomeCommandData[] = [];
      for (const evaluationId of ["evaluation-a", "evaluation-b"]) {
        evaluations.outcomes.push({
          tenantId: TENANT,
          evaluationId,
          traceId: TRACE_ID,
          evaluatorName: "Faithfulness",
          isGuardrail: false,
          status: "processed",
          passed: true,
          label: null,
          occurredAt: EVALUATED_AT,
          lastEventId: `last-${evaluationId}`,
        });
      }
      const backfill = TraceEvaluationOutcomesMigrationService.create({
        projects: {
          listAllWithOrganization: async () => ({
            projects: [{ id: TENANT, organizationId: "organization-1" }],
            orphanIds: [],
            next: null,
          }),
        },
        evaluations,
        anchors,
        commands: { recordEvaluationOutcomes: async (data) => void sent.push(...data) },
        logger: { warn: () => {} },
        now: () => EVALUATED_AT + 60_000,
      });

      const report = await backfill.recordEvaluationOutcomes({
        resumeFrom: null,
        dryRun: false,
        signal: new AbortController().signal,
        onPage: async () => {},
      });

      expect(
        sent.map(({ idempotencyKey, occurredAt, sourceEventId }) => ({
          idempotencyKey,
          occurredAt,
          sourceEventId,
        })),
      ).toEqual([
        {
          idempotencyKey: `${TENANT}:${TRACE_ID}:evaluation-outcome:backfill:evaluation-a`,
          occurredAt: TRACE_ANCHOR_MS,
          sourceEventId: "last-evaluation-a",
        },
        {
          idempotencyKey: `${TENANT}:${TRACE_ID}:evaluation-outcome:backfill:evaluation-b`,
          occurredAt: TRACE_ANCHOR_MS,
          sourceEventId: "last-evaluation-b",
        },
      ]);
      expect(report).toMatchObject({ projects: 1, outcomes: 2, skippedWithoutTrace: 0 });
    });
  });

  describe("given a project archived since its evaluations", () => {
    const archivedId = "p-archived";
    const projects = {
      listAllWithOrganization: async () => ({
        projects: [
          { id: archivedId, organizationId: "organization-1" },
          { id: TENANT, organizationId: "organization-1" },
        ],
        orphanIds: [],
        next: null,
      }),
    };

    const projectGone = new ProjectNotFoundError("p-archived");

    async function backfillWith({
      failure,
      resumeFrom = null,
      abortWhenGone = false,
    }: {
      failure: Error;
      abortWhenGone?: boolean;
      resumeFrom?: EvaluationOutcomesBackfillReport | null;
    }) {
      const { evaluations, anchors } = await compose();
      evaluations.outcomes.push({
        tenantId: TENANT,
        evaluationId: "evaluation-a",
        traceId: TRACE_ID,
        evaluatorName: "Faithfulness",
        isGuardrail: false,
        status: "processed",
        passed: true,
        label: null,
        occurredAt: EVALUATED_AT,
        lastEventId: "last-evaluation-a",
      });
      const sent: RecordEvaluationOutcomeCommandData[] = [];
      const saved: EvaluationOutcomesBackfillReport[] = [];
      const controller = new AbortController();
      const warned: unknown[] = [];
      const backfill = TraceEvaluationOutcomesMigrationService.create({
        projects,
        evaluations: {
          listEvaluationOutcomes: async (input) => {
            if (input.tenantId === archivedId) {
              if (abortWhenGone) controller.abort();
              throw failure;
            }
            return evaluations.listEvaluationOutcomes(input);
          },
        },
        anchors,
        commands: { recordEvaluationOutcomes: async (data) => void sent.push(...data) },
        logger: { warn: (payload) => void warned.push(payload) },
        now: () => EVALUATED_AT + 60_000,
      });
      const run = () =>
        backfill.recordEvaluationOutcomes({
          resumeFrom,
          dryRun: false,
          signal: controller.signal,
          onPage: async (report) => void saved.push(report),
        });
      return { run, sent, saved, warned };
    }

    /** @scenario "The backfill skips a project archived since its evaluations" */
    it("skips the project, counts it, and carries on with the next one", async () => {
      const { run, sent, saved, warned } = await backfillWith({
        failure: projectGone,
      });

      const report = await run();

      expect(sent.map(({ evaluationId }) => evaluationId)).toEqual(["evaluation-a"]);
      expect(report).toMatchObject({
        projects: 1,
        outcomes: 1,
        skippedProjects: 1,
        skippedProjectIds: [archivedId],
      });
      expect(saved[0]).toMatchObject({
        afterProjectId: archivedId,
        inProject: null,
        skippedProjects: 1,
        skippedProjectIds: [archivedId],
      });
      expect(report.afterProjectId).toBe(TENANT);
      expect(warned).toEqual([{ projectId: archivedId }]);
    });

    /** @scenario "The backfill skips a project archived since its evaluations" */
    it("saves the skip even when the run is aborted as the project is found gone", async () => {
      const { run, saved } = await backfillWith({ failure: projectGone, abortWhenGone: true });

      const report = await run();

      expect(report).toMatchObject({
        afterProjectId: archivedId,
        inProject: null,
        skippedProjects: 1,
      });
      expect(saved.at(-1)).toEqual(report);
    });

    /** @scenario "The backfill skips a project archived since its evaluations" */
    it("skips a project archived after part of it was saved", async () => {
      const { run, sent } = await backfillWith({
        failure: projectGone,
        resumeFrom: {
          sinceMs: EVALUATED_AT - 1,
          afterProjectId: null,
          inProject: {
            projectId: archivedId,
            after: { occurredAt: EVALUATED_AT, evaluationId: "evaluation-0" },
          },
          projects: 1,
          outcomes: 1,
          skippedWithoutTrace: 0,
          skippedProjects: 0,
          skippedProjectIds: [],
        },
      });

      const report = await run();

      expect(sent.map(({ evaluationId }) => evaluationId)).toEqual(["evaluation-a"]);
      // The archived project moves from `projects` to `skippedProjects`: counted once.
      expect(report).toMatchObject({
        projects: 1,
        outcomes: 2,
        skippedProjects: 1,
        inProject: null,
        afterProjectId: TENANT,
      });
    });

    /** The archived project sends one page of outcomes, then is found gone. */
    async function backfillArchivedAfterOnePage({ dryRun }: { dryRun: boolean }) {
      const outcome = (index: number) => ({
        evaluationId: `evaluation-${index}`,
        traceId: TRACE_ID,
        evaluatorName: "Faithfulness",
        isGuardrail: false,
        status: "processed" as const,
        passed: true,
        label: null,
        occurredAt: EVALUATED_AT + index,
        lastEventId: `last-evaluation-${index}`,
      });
      const anchors = { traceAnchors: async () => new Map([[TRACE_ID, EVALUATED_AT]]) };
      let archivedCalls = 0;
      const sent: RecordEvaluationOutcomeCommandData[] = [];
      const backfill = TraceEvaluationOutcomesMigrationService.create({
        projects,
        evaluations: {
          listEvaluationOutcomes: async ({ tenantId }) => {
            if (tenantId !== archivedId) return { outcomes: [], next: null };
            if (archivedCalls++ > 0) throw projectGone;
            return {
              outcomes: [outcome(1)],
              next: { occurredAt: EVALUATED_AT + 1, evaluationId: "evaluation-1" },
            };
          },
        },
        anchors,
        commands: { recordEvaluationOutcomes: async (data) => void sent.push(...data) },
        logger: { warn: () => {} },
        now: () => EVALUATED_AT + 60_000,
      });

      const saved: EvaluationOutcomesBackfillReport[] = [];
      const report = await backfill.recordEvaluationOutcomes({
        resumeFrom: null,
        dryRun,
        signal: new AbortController().signal,
        onPage: async (checkpoint) => void saved.push(checkpoint),
      });
      return { report, sent, saved };
    }

    /** @scenario "The backfill skips a project archived since its evaluations" */
    it("keeps the counts of pages sent before the project was archived", async () => {
      const { report, sent, saved } = await backfillArchivedAfterOnePage({ dryRun: false });

      expect(sent.map(({ evaluationId }) => evaluationId)).toEqual(["evaluation-1"]);
      expect(report).toMatchObject({
        projects: 0,
        outcomes: 1,
        skippedProjects: 1,
        skippedProjectIds: [archivedId],
      });
      expect(saved.at(-1)).toMatchObject({ outcomes: 1, skippedProjects: 1, inProject: null });
    });

    /** @scenario "The backfill skips a project archived since its evaluations" */
    it("reports the pages a dry run counted before the project was archived", async () => {
      const { report, sent, saved } = await backfillArchivedAfterOnePage({ dryRun: true });

      expect(sent).toEqual([]);
      expect(saved).toEqual([]);
      expect(report).toMatchObject({
        projects: 0,
        outcomes: 1,
        skippedProjects: 1,
        skippedProjectIds: [archivedId],
      });
    });

    /** @scenario "The backfill still fails on any other error" */
    it("still fails the run on any other error", async () => {
      const failure = new Error("clickhouse down");
      const { run } = await backfillWith({ failure });

      await expect(run()).rejects.toBe(failure);
    });
  });

  describe("given a report saved before projects could be skipped", () => {
    /** @scenario "A checkpoint saved before projects could be skipped still resumes" */
    it("reads it with no skipped projects", () => {
      const report = evaluationOutcomesBackfillReportSchema.parse({
        sinceMs: 1,
        afterProjectId: null,
        inProject: null,
        projects: 3,
        outcomes: 4,
        skippedWithoutTrace: 2,
      });

      expect(report.skippedProjects).toBe(0);
      expect(report.skippedProjectIds).toEqual([]);
    });
  });
});

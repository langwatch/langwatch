/**
 * @vitest-environment node
 * A reported result queues the trace for the online evaluations that run after it. ADR-249.
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { loggerSpy } = vi.hoisted(() => ({
  loggerSpy: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => loggerSpy,
}));

import type { MonitorApi, MonitorDependent } from "@langwatch/monitor-contract";
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi, TraceSummaryData } from "@langwatch/trace-contract";

import {
  LABELLED_REFUND,
  planOf,
  queryMonitor,
  SUMMARY,
} from "../../../../__tests__/support/evaluation-query-match.fixtures.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import { dependentEvaluationIdOf } from "../../../../rules/evaluation-dependent.rules.ts";
import { isEvaluationSampled } from "../../../../rules/evaluation-sampling.rules.ts";
import { EvaluationMicrobatchQueueService } from "../../../microbatch/services/evaluation-microbatch-queue.service.ts";
import {
  DependentTraceNotReadableError,
  EvaluationDependentDispatchService,
  type EvaluationReportedResult,
} from "../evaluation-dependent-dispatch.service.ts";

const PROJECT = "project-evaluation-test";
const UPSTREAM = "monitor-a";
const DEPENDENT = "monitor-test";
const TRACE = "trace-evaluation-test";

const result = (overrides: Partial<EvaluationReportedResult> = {}): EvaluationReportedResult => ({
  evaluationId: "evaluation-upstream",
  evaluatorId: UPSTREAM,
  traceId: TRACE,
  status: "processed",
  label: "unresolved",
  passed: null,
  score: null,
  details: "The customer asked twice",
  ...overrides,
});

const dependentMonitor = (input: { sample?: number; level?: "trace" | "thread" } = {}) =>
  queryMonitor({ plan: planOf([LABELLED_REFUND]), ...input });

function harness(
  input: {
    dependents?: MonitorDependent[];
    flag?: boolean | Error;
    summary?: TraceSummaryData | null;
    /** The summary only an unanchored read finds, as for a trace older than the anchored window. */
    olderSummary?: TraceSummaryData;
  } = {},
) {
  const queue = MemoryEvaluationMicrobatchQueueRepository.create();
  const findDependents = vi.fn<MonitorApi["findDependents"]>(
    async () => input.dependents ?? [{ monitor: dependentMonitor(), chainPlace: 2 }],
  );
  const dispatch = EvaluationDependentDispatchService.create({
    monitors: createApiFixture<MonitorApi>({ findDependents }),
    traces: createApiFixture<TraceApi>({
      findSummary: async ({ occurredAtMs }) => {
        if (input.olderSummary) return occurredAtMs === undefined ? input.olderSummary : null;
        return input.summary === undefined ? { ...SUMMARY, occurredAt: 1_000 } : input.summary;
      },
    }),
    flag: {
      isOnStrictly: async () => {
        if (input.flag instanceof Error) throw input.flag;
        return input.flag ?? true;
      },
    },
    queue: EvaluationMicrobatchQueueService.create({ queue }),
  });
  const report = (reported: EvaluationReportedResult = result()) =>
    dispatch.dispatch({ tenantId: PROJECT, result: reported, occurredAt: 2_000 });
  const queued = () =>
    queue.takeDue({
      projectId: PROJECT,
      monitorId: DEPENDENT,
      now: Number.MAX_SAFE_INTEGER,
      limit: 10,
    });
  return { queue, findDependents, report, queued };
}

/** A trace id the given sample leaves out. */
function traceOutsideSample(sample: number): string {
  for (let index = 0; ; index += 1) {
    const traceId = `trace-${index}`;
    if (!isEvaluationSampled({ traceId, monitorId: DEPENDENT, sample })) return traceId;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a reported result for an evaluation others run after", () => {
  describe("when it is processed on a trace", () => {
    /** @scenario "A reported result queues the trace for the evaluations that run after it" */
    it("queues the trace for the dependent with the trace fields and the upstream result", async () => {
      const { report, queued, findDependents } = harness();

      await report();

      expect(findDependents).toHaveBeenCalledWith({ projectId: PROJECT, id: UPSTREAM });
      expect(await queued()).toEqual([
        {
          slot: `${TRACE}/${dependentEvaluationIdOf({ upstreamEvaluationId: "evaluation-upstream", monitorId: DEPENDENT })}`,
          entry: {
            ticks: 0,
            data: expect.objectContaining({
              tenantId: PROJECT,
              traceId: TRACE,
              evaluatorId: DEPENDENT,
              occurredAt: 1_000,
              isGuardrail: false,
              dependency: {
                evaluatorId: UPSTREAM,
                evaluationId: "evaluation-upstream",
                status: "processed",
                label: "unresolved",
                passed: null,
                score: null,
                details: "The customer asked twice",
              },
            }),
          },
        },
      ]);
    });

    /** @scenario "The dependent run's id is the same for the same upstream result" */
    it("queues both deliveries under the same evaluation id", async () => {
      const first = harness();
      const second = harness();

      await first.report();
      await second.report();

      const [a] = await first.queued();
      const [b] = await second.queued();
      const id = dependentEvaluationIdOf({
        upstreamEvaluationId: "evaluation-upstream",
        monitorId: DEPENDENT,
      });
      expect(a?.entry?.data.evaluationId).toBe(id);
      expect(b?.entry?.data.evaluationId).toBe(id);
    });

    /** @scenario "A result on a trace older than the anchored read still queues its dependents" */
    it("reads the summary unanchored when the anchored read finds none", async () => {
      const { report, queued } = harness({ olderSummary: { ...SUMMARY, occurredAt: 500 } });

      await report();

      const [held] = await queued();
      expect(held?.entry?.data).toMatchObject({ traceId: TRACE, occurredAt: 500 });
    });

    /** @scenario "A dependent run that already drained is not queued again" */
    it("queues nothing for a retried result whose run already left the queue", async () => {
      const { report, queued, queue } = harness();
      await report();
      const [first] = await queued();
      await queue.remove({ projectId: PROJECT, monitorId: DEPENDENT, slots: [first!.slot] });

      await report();

      expect(await queued()).toEqual([]);
    });

    /** @scenario "A redelivered result keeps one queued run and another result on the trace adds its own" */
    it("holds one run for a redelivered result and a second for another result", async () => {
      const { report, queued } = harness();

      await report();
      await report();
      await report(result({ evaluationId: "evaluation-upstream-again", label: "resolved" }));

      const held = await queued();
      expect(
        held
          .map((one) => one.entry?.data.dependency?.evaluationId)
          .toSorted((a, b) => String(a).localeCompare(String(b))),
      ).toEqual(["evaluation-upstream", "evaluation-upstream-again"]);
      expect(new Set(held.map((one) => one.entry?.data.traceId))).toEqual(new Set([TRACE]));
    });
  });

  describe("when nothing should run", () => {
    /** @scenario "A skipped or failed upstream result queues the run with its status" */
    it.each(["skipped", "error"] as const)(
      "queues the run for a %s result, carrying the status",
      async (status) => {
        const { report, queued, findDependents } = harness();

        await report(result({ status, label: null }));

        expect(findDependents).toHaveBeenCalledWith({ projectId: PROJECT, id: UPSTREAM });
        const [held] = await queued();
        expect(held?.entry?.data.dependency).toMatchObject({
          evaluationId: "evaluation-upstream",
          status,
        });
      },
    );

    /** @scenario "A result on no trace queues nothing" */
    it("queues nothing for a result on no trace", async () => {
      const { report, queued } = harness();

      await report(result({ traceId: undefined }));

      expect(await queued()).toEqual([]);
    });

    /** @scenario "Without the micro-batch flag a reported result queues nothing" */
    it("queues nothing without the micro-batch flag", async () => {
      const { report, queued, findDependents } = harness({ flag: false });

      await report();

      expect(await queued()).toEqual([]);
      expect(findDependents).not.toHaveBeenCalled();
    });

    /** @scenario "A trace outside the dependent evaluation's sample is not queued" */
    it("queues nothing for a trace outside the dependent's sample", async () => {
      const traceId = traceOutsideSample(0.1);
      const { report, queue } = harness({
        dependents: [{ monitor: dependentMonitor({ sample: 0.1 }), chainPlace: 2 }],
      });

      await report(result({ traceId }));

      expect(await queue.findMonitors({ projectId: PROJECT })).toEqual([]);
    });

    /** @scenario "A dependent evaluation that does not run on the micro-batch is not queued" */
    it("queues nothing for a conversation-level dependent", async () => {
      const { report, queue } = harness({
        dependents: [{ monitor: dependentMonitor({ level: "thread" }), chainPlace: 2 }],
      });

      await report();

      expect(await queue.findMonitors({ projectId: PROJECT })).toEqual([]);
    });

    /** @scenario "A dependent evaluation past the third in its chain is dropped and logged" */
    it("drops and logs a dependent fourth in its chain", async () => {
      const { report, queued } = harness({
        dependents: [{ monitor: dependentMonitor(), chainPlace: 4 }],
      });

      await report();

      expect(await queued()).toEqual([]);
      expect(loggerSpy.warn).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorId: DEPENDENT, chainPlace: 4 }),
        expect.any(String),
      );
    });

    /** @scenario "A dependent evaluation caught in a loop is dropped and logged" */
    it("drops and logs a dependent caught in a loop", async () => {
      const { report, queued } = harness({
        dependents: [{ monitor: dependentMonitor(), chainPlace: null }],
      });

      await report();

      expect(await queued()).toEqual([]);
      expect(loggerSpy.warn).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorId: DEPENDENT, chainPlace: null }),
        expect.any(String),
      );
    });

    /** @scenario "A trace whose summary cannot be read yet is delivered again" */
    it("throws for a trace with no summary yet, so the result is delivered again", async () => {
      const { report, queued } = harness({ summary: null });

      await expect(report()).rejects.toBeInstanceOf(DependentTraceNotReadableError);

      expect(await queued()).toEqual([]);
    });

    /** @scenario "A flag that cannot be read is delivered again" */
    it("throws when the flag cannot be read, so the result is delivered again", async () => {
      const failure = new Error("flag store down");
      const { report, queued, findDependents } = harness({ flag: failure });

      await expect(report()).rejects.toBe(failure);

      expect(await queued()).toEqual([]);
      expect(findDependents).not.toHaveBeenCalled();
    });
  });
});

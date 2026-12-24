import {
  type CompleteEvaluationCommandData,
  EVALUATION_COMMAND_TYPES,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import { createTenantId } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationStuckRunRepository } from "../../../../repositories/evaluation-stuck-run.repository.ts";
import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import { MemoryEvaluationStuckRunRepository } from "../../../../repositories/memory/memory.evaluation-stuck-run.repository.ts";
import {
  STUCK_RUN_REASON,
  STUCK_RUN_SWEEP_LIMIT,
  STUCK_RUN_SWEEP_PAGES,
} from "../../../../rules/evaluation-stuck-run.rules.ts";
import { EvaluationCommandService } from "../../../../services/evaluation-command.service.ts";
import { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import { EvaluationStuckRunSweepService } from "../evaluation-stuck-run-sweep.service.ts";

const TENANT = "project-stuck";
const NOW = Date.UTC(2026, 11, 19, 12);
const HOUR_MS = 60 * 60 * 1000;

function run(overrides: Partial<EvaluationRunData>): EvaluationRunData {
  return {
    evaluationId: "evaluation-1",
    evaluatorId: "evaluator-1",
    evaluatorType: "langevals/exact_match",
    evaluatorName: "Exact match",
    traceId: "trace-1",
    isGuardrail: false,
    status: "scheduled",
    score: null,
    passed: null,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: NOW - 7 * HOUR_MS,
    updatedAt: NOW - 7 * HOUR_MS,
    LastEventOccurredAt: NOW - 7 * HOUR_MS,
    archivedAt: null,
    scheduledAt: NOW - 7 * HOUR_MS,
    startedAt: null,
    completedAt: null,
    costId: null,
    ...overrides,
  };
}

function erasedRuns({ count }: { count: number }): EvaluationRunData[] {
  return Array.from({ length: count }, (_, index) =>
    run({
      evaluationId: `evaluation-erased-${String(index).padStart(5, "0")}`,
      traceId: `trace-erased-${index}`,
      updatedAt: NOW - 30 * HOUR_MS,
    }),
  );
}

async function sweepOver({
  runs,
  refuse = false,
  erasedTraceIds = [],
  placementDown = false,
}: {
  runs: EvaluationRunData[];
  refuse?: boolean;
  erasedTraceIds?: string[];
  placementDown?: boolean;
}) {
  const stored = MemoryEvaluationRunRepository.create();
  for (const data of runs) await stored.upsert({ tenantId: TENANT, data });
  const completions: CompleteEvaluationCommandData[] = [];
  const memory = MemoryEvaluationStuckRunRepository.create({ runs: stored });
  const reads: Parameters<EvaluationStuckRunRepository["findStuck"]>[0][] = [];
  const stuckRuns: EvaluationStuckRunRepository = {
    findStuck: async (input) => {
      reads.push(input);
      const page = await memory.findStuck(input);
      return { ...page, everyPlacementRead: !placementDown };
    },
  };
  const sweep = EvaluationStuckRunSweepService.create({
    stuckRuns,
    commands: {
      completeEvaluation: async (data) => {
        if (refuse) throw new Error("queue refused the completion");
        completions.push(data);
      },
    },
    erasedTraces: EvaluationErasedTraceService.create({
      traces: createApiFixture<TraceApi>({
        findErasedTraceIds: async ({ traceIds }) =>
          traceIds.filter((traceId) => erasedTraceIds.includes(traceId)),
      }),
    }),
  });
  return { sweep, completions, reads };
}

describe("the stuck-run sweep", () => {
  describe("given a run unfinished past the bound", () => {
    /** @scenario "A run unfinished past the bound ends as an error with its reason" */
    it("completes the run as an error that names why", async () => {
      const { sweep, completions } = await sweepOver({ runs: [run({})] });

      await expect(sweep.sweep({ nowMs: NOW })).resolves.toBe(1);

      expect(completions).toEqual([
        {
          tenantId: TENANT,
          evaluationId: "evaluation-1",
          status: "error",
          error: STUCK_RUN_REASON,
          details: STUCK_RUN_REASON,
          occurredAt: NOW,
        },
      ]);
    });
  });

  describe("given runs still making progress or already finished", () => {
    /** @scenario "A run that is still making progress is left alone" */
    it("touches neither", async () => {
      const { sweep, completions } = await sweepOver({
        runs: [
          run({ evaluationId: "evaluation-live", status: "in_progress", updatedAt: NOW - HOUR_MS }),
          run({ evaluationId: "evaluation-done", status: "processed" }),
        ],
      });

      await expect(sweep.sweep({ nowMs: NOW })).resolves.toBe(0);
      expect(completions).toEqual([]);
    });
  });

  describe("when two sweeps run over the same stuck run", () => {
    /** @scenario "Two sweeps end a stuck run once" */
    it("sends the completion for the same run both times", async () => {
      const { sweep, completions } = await sweepOver({ runs: [run({})] });

      await sweep.sweep({ nowMs: NOW });
      await sweep.sweep({ nowMs: NOW + HOUR_MS });

      expect(completions).toHaveLength(2);
      const Complete = EvaluationCommandService.create().complete;
      const jobIds = new Set(completions.map((c) => Complete.makeJobId?.(c)));
      expect(jobIds).toEqual(new Set([`${TENANT}:evaluation-1:complete`]));
      const events = await Promise.all(
        completions.map(async (data) => {
          const [event] = await new Complete().handle({
            tenantId: createTenantId(TENANT),
            aggregateId: data.evaluationId,
            type: EVALUATION_COMMAND_TYPES.COMPLETE,
            data,
          });
          return event;
        }),
      );
      const keys = new Set(events.map((event) => event?.idempotencyKey));
      expect(keys).toEqual(new Set([`${TENANT}:evaluation-1:completed`]));
    });
  });

  describe("given a stuck run of a trace deleted forever", () => {
    /** @scenario "A stuck run of a deleted trace is left unwritten" */
    it("sends no completion for it", async () => {
      const { sweep, completions } = await sweepOver({
        runs: [run({}), run({ evaluationId: "evaluation-erased", traceId: "trace-erased" })],
        erasedTraceIds: ["trace-erased"],
      });

      await expect(sweep.sweep({ nowMs: NOW })).resolves.toBe(1);
      expect(completions.map((c) => c.evaluationId)).toEqual(["evaluation-1"]);
    });
  });

  describe("given more stuck runs of deleted traces than one sweep ends", () => {
    /** @scenario "Runs of deleted traces do not hold back other stuck runs" */
    it("pages past them and ends the stuck run behind them", async () => {
      const erased = Array.from({ length: STUCK_RUN_SWEEP_LIMIT }, (_, index) =>
        run({
          evaluationId: `evaluation-erased-${index}`,
          traceId: `trace-erased-${index}`,
          updatedAt: NOW - 30 * HOUR_MS + index,
        }),
      );
      const { sweep, completions } = await sweepOver({
        runs: [...erased, run({ evaluationId: "evaluation-live" })],
        erasedTraceIds: erased.flatMap((one) => (one.traceId ? [one.traceId] : [])),
      });

      await expect(sweep.sweep({ nowMs: NOW })).resolves.toBe(1);
      expect(completions.map((c) => c.evaluationId)).toEqual(["evaluation-live"]);
    });
  });

  describe("given more stuck runs of deleted traces than one sweep ends, all changed at once", () => {
    /** @scenario "Runs of deleted traces that changed at the same moment are each read once" */
    it("pages past them and ends the stuck run behind them", async () => {
      const erased = erasedRuns({ count: 2 * STUCK_RUN_SWEEP_LIMIT });
      const { sweep, completions } = await sweepOver({
        runs: [...erased, run({ evaluationId: "evaluation-live" })],
        erasedTraceIds: erased.flatMap((one) => (one.traceId ? [one.traceId] : [])),
      });

      await expect(sweep.sweep({ nowMs: NOW })).resolves.toBe(1);
      expect(completions.map((c) => c.evaluationId)).toEqual(["evaluation-live"]);
    });
  });

  describe("given more stuck runs of deleted traces than one sweep reads", () => {
    /** @scenario "The next sweep reads on from where a sweep stopped" */
    it("ends the stuck run behind them on a later sweep", async () => {
      const erased = erasedRuns({ count: STUCK_RUN_SWEEP_PAGES * STUCK_RUN_SWEEP_LIMIT + 1 });
      const { sweep, completions } = await sweepOver({
        runs: [...erased, run({ evaluationId: "evaluation-live" })],
        erasedTraceIds: erased.flatMap((one) => (one.traceId ? [one.traceId] : [])),
      });

      await expect(sweep.sweep({ nowMs: NOW })).resolves.toBe(0);
      await expect(sweep.sweep({ nowMs: NOW + 60_000 })).resolves.toBe(1);
      expect(completions.map((c) => c.evaluationId)).toEqual(["evaluation-live"]);
    });
  });

  describe("given a placement that did not answer while the sweep read past deleted traces", () => {
    /** @scenario "A sweep that could not read a placement does not resume past it" */
    it("starts the next sweep from the beginning", async () => {
      const erased = erasedRuns({ count: STUCK_RUN_SWEEP_PAGES * STUCK_RUN_SWEEP_LIMIT + 1 });
      const { sweep, reads } = await sweepOver({
        runs: erased,
        erasedTraceIds: erased.flatMap((one) => (one.traceId ? [one.traceId] : [])),
        placementDown: true,
      });

      await sweep.sweep({ nowMs: NOW });
      const firstOfNext = reads.length;
      await sweep.sweep({ nowMs: NOW + 60_000 });

      expect(reads[firstOfNext]?.after).toBeUndefined();
    });
  });

  describe("when the completion cannot be sent", () => {
    /** @scenario "A sweep that cannot end a run fails" */
    it("fails the sweep", async () => {
      const { sweep } = await sweepOver({ runs: [run({})], refuse: true });

      await expect(sweep.sweep({ nowMs: NOW })).rejects.toThrow("could not end 1 of 1 runs");
    });
  });
});

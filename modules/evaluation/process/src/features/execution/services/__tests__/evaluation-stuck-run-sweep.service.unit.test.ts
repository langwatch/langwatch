import type {
  CompleteEvaluationCommandData,
  EvaluationRunData,
} from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import { MemoryEvaluationStuckRunRepository } from "../../../../repositories/memory/memory.evaluation-stuck-run.repository.ts";
import { STUCK_RUN_REASON } from "../../../../rules/evaluation-stuck-run.rules.ts";
import { EvaluationCommandService } from "../../../../services/evaluation-command.service.ts";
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

async function sweepOver({
  runs,
  refuse = false,
}: {
  runs: EvaluationRunData[];
  refuse?: boolean;
}) {
  const stored = MemoryEvaluationRunRepository.create();
  for (const data of runs) await stored.upsert({ tenantId: TENANT, data });
  const completions: CompleteEvaluationCommandData[] = [];
  const sweep = EvaluationStuckRunSweepService.create({
    stuckRuns: MemoryEvaluationStuckRunRepository.create({ runs: stored }),
    commands: {
      completeEvaluation: async (data) => {
        if (refuse) throw new Error("queue refused the completion");
        completions.push(data);
      },
    },
  });
  return { sweep, completions };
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
      const complete = EvaluationCommandService.create().complete;
      const jobIds = new Set(completions.map((c) => complete.makeJobId?.(c)));
      expect(jobIds).toEqual(new Set([`${TENANT}:evaluation-1:complete`]));
    });
  });

  describe("when the completion cannot be sent", () => {
    /** @scenario "A sweep that cannot end a run fails so the outbox retries it" */
    it("fails the sweep", async () => {
      const { sweep } = await sweepOver({ runs: [run({})], refuse: true });

      await expect(sweep.sweep({ nowMs: NOW })).rejects.toThrow("could not end 1 of 1 runs");
    });
  });
});

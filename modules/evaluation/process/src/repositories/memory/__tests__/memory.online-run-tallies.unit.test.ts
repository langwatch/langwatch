/**
 * @vitest-environment node
 * The memory twin of the usage report's count of online runs.
 * @see modules/ops/specs/usage-report-online-evaluations.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationRepositories } from "../memory.evaluation.repositories.ts";

const TENANT = "project-tallies";
const NOW = 1_792_922_700_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const failedRun = (run: Pick<EvaluationRunData, "evaluationId" | "origin">): EvaluationRunData => ({
  evaluatorId: "deleted-evaluation",
  evaluatorType: "langevals/llm_boolean",
  evaluatorName: null,
  traceId: "trace-1",
  isGuardrail: false,
  status: "error",
  score: null,
  passed: null,
  label: null,
  details: null,
  inputs: null,
  error: "refused",
  errorDetails: null,
  createdAt: NOW,
  updatedAt: NOW,
  LastEventOccurredAt: NOW,
  archivedAt: null,
  scheduledAt: NOW,
  startedAt: NOW,
  completedAt: NOW,
  costId: null,
  ...run,
});

describe("given an online run and one without an origin, both of a deleted evaluation", () => {
  describe("when the project's online runs are read", () => {
    /** @scenario "The counts held in memory leave out a deleted evaluation's run without an origin" */
    it("counts the online run alone", async () => {
      const { runs, monitorPerformance } = MemoryEvaluationRepositories.create();
      await runs.upsert({
        tenantId: TENANT,
        data: failedRun({ evaluationId: "recorded", origin: "online" }),
      });
      await runs.upsert({
        tenantId: TENANT,
        data: failedRun({ evaluationId: "unknown", origin: null }),
      });

      const tallies = await monitorPerformance.findOnlineRunTallies({
        tenantId: TENANT,
        evaluatorIds: ["another-evaluation"],
        since: NOW - 7 * DAY_MS,
      });

      expect(tallies).toEqual([expect.objectContaining({ runs: 1, errors: 1, skipped: 0 })]);
    });
  });
});

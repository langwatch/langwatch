/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { EvaluationMonitorLookupService } from "../../../monitors/services/evaluation-monitor-lookup.service.ts";
import type { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import {
  DRAFT_MONITOR_ID,
  EvaluationVerdictRunService,
} from "../evaluation-verdict-run.service.ts";

const FAILS_ON_TRUE: EvaluatorEngine = {
  kind: "llm_judge",
  resultType: "pass_fail",
  failOn: ["true"],
};

const ANSWERED_TRUE: SingleEvaluationResult = {
  status: "processed",
  passed: true,
  score: 1,
  details: "The output is rude.",
  cost: { amount: 0.001, currency: "USD" },
};

describe("Feature: Test an unsaved online evaluation on the project's own traces", () => {
  describe("given a draft judge whose failOn is true, answering true on a trace", () => {
    /** @scenario "The draft judge runs with its failing answers, as an online run does" */
    it("hands the run the draft's engine as an online run's monitor and fails the answer", async () => {
      const handed: unknown[] = [];
      const runner = EvaluationVerdictRunService.create({
        execution: {
          executeForData: async (input) => {
            handed.push(input);
            return ANSWERED_TRUE;
          },
        },
      });

      const result = await runner.runDraft({
        projectId: "project-1",
        evaluatorType: "langevals/llm_boolean",
        data: { type: "default", data: { output: "go away" } },
        settings: { prompt: "Return true when the output is rude" },
        engine: FAILS_ON_TRUE,
      });

      expect(result).toMatchObject({ passed: false, score: 0, label: "true" });
      expect(handed[0]).toMatchObject({
        monitor: {
          id: DRAFT_MONITOR_ID,
          isGuardrail: false,
          isThreadLevel: false,
          engine: FAILS_ON_TRUE,
        },
      });
      expect(handed[0]).not.toHaveProperty("traceId");
    });
  });

  describe("given a draft of a saved online evaluation that runs PII detection", () => {
    const readers: Readonly<Record<string, MonitorApi["getForReaders"]>> = {
      older: async () => buildMonitor({ ranPiiBeforePrice: true }),
      newer: async () => buildMonitor({ ranPiiBeforePrice: false }),
      unreadable: () => Promise.reject(new Error("the store is down")),
    };
    const PII = "presidio/pii_detection";

    /** @scenario "A test of a moved check is dated by its online evaluation" */
    it.each([
      { monitor: "older", evaluatorType: PII, datedAt: 0 },
      { monitor: "newer", evaluatorType: PII, datedAt: undefined },
      { monitor: "unreadable", evaluatorType: PII, datedAt: undefined },
      { monitor: "older", evaluatorType: "langevals/llm_boolean", datedAt: undefined },
    ])("dates $evaluatorType of the $monitor one as $datedAt", async (given) => {
      const executeForData = vi.fn<EvaluationExecutionService["executeForData"]>(
        async () => ANSWERED_TRUE,
      );
      const runner = EvaluationVerdictRunService.create({
        execution: { executeForData },
        monitors: EvaluationMonitorLookupService.create({
          monitors: createApiFixture<MonitorApi>({ getForReaders: readers[given.monitor] }),
          settingsRecovery: { isDisabled: async () => false },
        }),
      });

      await runner.runDraft({
        projectId: "project-1",
        evaluatorType: given.evaluatorType,
        evaluatorId: "evaluator-new",
        data: { type: "default", data: { output: "jane@example.com" } },
        settings: {},
        engine: null,
        monitorId: "monitor-1",
      });

      const run = executeForData.mock.calls[0]?.[0];
      expect(run?.piiDatedAt).toBe(given.datedAt);
      expect(run).not.toHaveProperty("monitorId");
    });
  });
});

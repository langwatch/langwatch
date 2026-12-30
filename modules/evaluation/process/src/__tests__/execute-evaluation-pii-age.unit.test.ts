/**
 * @vitest-environment node
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const PII = "presidio/pii_detection";

describe("given an online evaluation that runs a saved PII evaluator", () => {
  describe("when its queued run is executed", () => {
    /** @scenario "A queued PII evaluation names its evaluator and its own age" */
    it("hands the run its evaluator and when it was made", async () => {
      const monitor = buildMonitor({
        id: "monitor_p",
        projectId: "project_p",
        checkType: PII,
        evaluator: {
          id: "evaluator_p",
          projectId: "project_p",
          version: 1,
          type: "evaluator",
          config: { evaluatorType: PII, settings: {} },
        },
      });
      const deps = buildExecutionDeps({ monitor });

      await EvaluationExecutionIntentService.create(deps).handle(
        buildExecuteCommand({
          tenantId: "project_p",
          evaluatorId: "monitor_p",
          evaluatorType: PII,
          evaluationId: "eval_p",
          traceId: "trace_p",
        }),
      );

      expect(deps.evaluations.executeForTrace.mock.calls[0]?.[0]).toMatchObject({
        evaluatorId: "evaluator_p",
        monitor: { createdAt: monitor.createdAt.getTime() },
      });
    });
  });
});

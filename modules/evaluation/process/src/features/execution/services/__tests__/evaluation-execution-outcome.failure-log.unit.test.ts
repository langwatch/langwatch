/**
 * @vitest-environment node
 * Every line an online evaluation's failure logs names the evaluator, its engine, the upstream's
 * status and error type, and the project, so a burst of failures can be traced to its cause.
 * @see modules/evaluation/specs/evaluator-failure-logs.feature
 */
import {
  EvaluatorExecutionError,
  EvaluatorInputTooLargeError,
} from "@langwatch/evaluation-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { WorkflowRunnerStartingError } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import {
  buildExecuteCommand,
  buildMonitor,
} from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import type { EvaluationCommandDispatcherService } from "../../../../services/evaluation-command-dispatcher.service.ts";
import type { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import type { EvaluationReportedEventService } from "../../../../services/evaluation-reported-event.service.ts";
import { EvaluationExecutionFailureService } from "../evaluation-execution-failure.service.ts";
import { EvaluationExecutionOutcomeService } from "../evaluation-execution-outcome.service.ts";
import type { PreparedEvaluation } from "../evaluation-execution-preparation.service.ts";
import type { EvaluationExecutionReceiptService } from "../evaluation-execution-receipt.service.ts";

function serviceFailingWith(error: unknown) {
  const { logger, lines } = createTestLogger();
  const retried: unknown[] = [];
  const reportedEvents = createApiFixture<EvaluationReportedEventService>({
    emit: () => Promise.resolve([]),
  });
  const failures = EvaluationExecutionFailureService.create({
    reportedEvents,
    erasedTraces: createApiFixture<EvaluationErasedTraceService>({
      isErased: () => Promise.resolve(false),
    }),
    retries: createApiFixture<EvaluationCommandDispatcherService>({
      retryEvaluation: (input) => {
        retried.push(input);
        return Promise.resolve();
      },
    }),
    retryWindowMs: Number.MAX_SAFE_INTEGER,
    logger,
  });
  const service = EvaluationExecutionOutcomeService.create({
    executionReceipt: createApiFixture<EvaluationExecutionReceiptService>({
      execute: () => Promise.reject(error),
    }),
    reportedEvents,
    failures,
    retiredJudges: { askedModelOf: async () => ({}) },
  });
  return { service, lines, retried };
}

const prepared: PreparedEvaluation = {
  monitor: buildMonitor(),
  evaluatorType: "langevals/llm_boolean",
  evaluatorVersion: 3,
  engine: { kind: "decision", resultType: "pass_fail" },
  settings: null,
  source: "config-settings",
};

const named = {
  projectId: "project-evaluation-test",
  evaluatorId: "monitor-test",
  evaluatorType: "langevals/llm_boolean",
  engine: "decision",
};

describe("given an online evaluation that fails", () => {
  describe("when its evaluator service answers HTTP 500", () => {
    /** @scenario "An online evaluation whose evaluator service answers 500 logs the evaluator and the upstream status" */
    it("logs the evaluator, its engine, the upstream status and the error type", async () => {
      const { service, lines } = serviceFailingWith(
        new EvaluatorExecutionError("500 Internal Server Error", {
          meta: { evaluatorType: "langevals/llm_boolean", httpStatus: 500 },
        }),
      );

      await service.execute(buildExecuteCommand().data, prepared);

      expect(lines.findLine("error", "Evaluation execution failed")).toMatchObject({
        ...named,
        code: "evaluator_execution_error",
        errorType: "EvaluatorExecutionError",
        upstreamStatus: 500,
        error: { type: "EvaluatorExecutionError", stack: expect.any(String) },
      });
    });
  });

  describe("when its evaluator refuses the trace's input as too large", () => {
    /** @scenario "A customer-fixable evaluator failure logs the evaluator and its engine" */
    it("logs the skip with the evaluator, its engine and the error type", async () => {
      const { service, lines } = serviceFailingWith(new EvaluatorInputTooLargeError());

      await service.execute(buildExecuteCommand().data, prepared);

      expect(lines.findLine("info", "Customer-fixable evaluator failure")).toMatchObject({
        ...named,
        code: "evaluator_input_too_large",
        errorType: "EvaluatorInputTooLargeError",
      });
    });
  });

  describe("when its evaluator service is not up yet", () => {
    /** @scenario "An evaluator that is not up yet logs the evaluator and the upstream status before the retry" */
    it("logs the retry with the evaluator and the upstream status", async () => {
      const { service, lines, retried } = serviceFailingWith(
        new EvaluatorExecutionError("503 Service Unavailable", {
          meta: { evaluatorType: "langevals/llm_boolean", httpStatus: 503 },
          httpStatus: 503,
          retryable: true,
        }),
      );

      await service.execute(buildExecuteCommand({ occurredAt: Date.now() }).data, prepared);

      expect(retried).toHaveLength(1);
      expect(lines.findLine("warn", "the evaluation is retried")).toMatchObject({
        ...named,
        upstreamStatus: 503,
      });
    });
  });

  describe("when its workflow runner is still starting", () => {
    /** @scenario "A queued online evaluation that meets a starting runner is tried again" */
    it("sends it back to the queue after the wait the error asks for, not recorded as failed", async () => {
      const { service, retried } = serviceFailingWith(new WorkflowRunnerStartingError());

      const events = await service.execute(
        buildExecuteCommand({ occurredAt: Date.now() }).data,
        prepared,
      );

      expect(retried).toHaveLength(1);
      expect(retried[0]).toMatchObject({ delayMs: 30_000 });
      expect(events.map((event) => event.type)).toEqual([expect.stringMatching(/attempt_failed/i)]);
    });
  });
});

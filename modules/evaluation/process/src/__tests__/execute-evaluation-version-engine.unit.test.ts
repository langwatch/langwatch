/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */

import type { EvaluationProcessingEvent } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return event.data;
}

async function runWith({ checkType, config }: { checkType: string; config: unknown }) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "monitor_v",
      projectId: "project_v",
      checkType,
      evaluatorLabel: "production",
      evaluator: { id: "evaluator_v", projectId: "project_v", config, version: 3 },
    }),
  });
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: "project_v",
      evaluatorId: "monitor_v",
      evaluatorType: checkType,
      evaluationId: "eval_v",
      traceId: "trace_v",
    }),
  );
  const call = deps.evaluations.executeForTrace.mock.calls[0]?.[0];
  if (!call) throw new Error("executeForTrace was not called");
  return { call, events };
}

describe("Feature: An online evaluation runs the evaluator version its monitor resolves", () => {
  describe("given the label points at a version with another engine than the monitor row", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario The engine comes from the resolved version, not from the monitor row */
      it("calls the engine the version names and reports it", async () => {
        const { call, events } = await runWith({
          checkType: "openai/moderation",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
        });

        expect(call.evaluatorType).toBe("langevals/exact_match");
        expect(reportedOf(events).evaluatorType).toBe("langevals/exact_match");
      });
    });
  });

  describe("given the version config names no engine", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A version without an engine in its config keeps the monitor's engine */
      it("calls the monitor's engine", async () => {
        const { call } = await runWith({ checkType: "custom/workflow-eval", config: {} });

        expect(call.evaluatorType).toBe("custom/workflow-eval");
      });
    });
  });
});

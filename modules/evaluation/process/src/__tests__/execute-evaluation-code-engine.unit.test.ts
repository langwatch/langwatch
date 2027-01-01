/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-code-engine.feature
 */
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import type { EvaluationMonitorReference } from "../features/execution/services/evaluation-monitor-judgments.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const INLINE: EvaluatorEngine = { kind: "code", source: "inline" };

/** The monitor reference the execution is handed for a code evaluator storing `engine`. */
async function referenceFor(engine: EvaluatorEngine | null): Promise<EvaluationMonitorReference> {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "monitor_c",
      projectId: "project_c",
      checkType: "code/evaluator_c",
      evaluator: {
        id: "evaluator_c",
        projectId: "project_c",
        version: 2,
        type: "code",
        config: {},
        engine,
      },
    }),
  });
  await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: "project_c",
      evaluatorId: "monitor_c",
      evaluatorType: "code/evaluator_c",
      evaluationId: "eval_c",
      traceId: "trace_c",
    }),
  );
  const call = deps.evaluations.executeForTrace.mock.calls[0]?.[0] as
    | { monitor?: EvaluationMonitorReference }
    | undefined;
  if (!call?.monitor) throw new Error("expected the execution to be handed its monitor");
  return call.monitor;
}

describe("Feature: An online evaluation runs inline code as its code engine", () => {
  describe("given a monitor on a code evaluator version that stores no engine", () => {
    /** @scenario Code saved before engines were stored keeps running as before */
    it("hands the execution the engine marked as derived", async () => {
      const monitor = await referenceFor(null);

      expect(monitor).toMatchObject({ engine: INLINE, isEngineDerived: true });
    });
  });

  describe("given a monitor on a code evaluator version that stores its engine", () => {
    /** @scenario Code saved before engines were stored keeps running as before */
    it("hands the execution the stored engine", async () => {
      const monitor = await referenceFor(INLINE);

      expect(monitor.engine).toEqual(INLINE);
      expect(monitor).not.toHaveProperty("isEngineDerived");
    });
  });
});

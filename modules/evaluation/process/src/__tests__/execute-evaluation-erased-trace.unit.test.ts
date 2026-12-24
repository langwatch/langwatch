/**
 * An online evaluation of a trace deleted forever before it ran or while it was running (ADR-217).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
} from "./support/evaluation-execution.fixtures.ts";

const VERDICT: EvaluationExecutionResult = {
  status: "processed",
  score: 1,
  details: "The caller asked about their invoice",
  inputs: { input: "Where is my invoice?" },
};

function evaluated() {
  const command = buildExecuteCommand();
  const deps = buildExecutionDeps({ executionResult: VERDICT });
  const offloaded: unknown[] = [];
  const execution = EvaluationExecutionIntentService.create({
    ...deps,
    inputsOffload: {
      offload: async ({ inputs }) => {
        offloaded.push(inputs);
        return inputs;
      },
    },
  });
  const { tenantId: projectId, traceId } = command.data;
  return {
    deps,
    offloaded,
    run: () => execution.handle(command),
    deleteTrace: () => deps.traces.erased.deleteForever({ projectId, traceId }),
  };
}

describe("given an online evaluation of a trace", () => {
  it("records its result and stores its inputs while the trace exists", async () => {
    const { run, offloaded } = evaluated();

    expect(await run()).toHaveLength(1);
    expect(offloaded).toEqual([VERDICT.inputs]);
  });

  describe("when the trace is deleted forever while the evaluator runs", () => {
    /** @scenario An evaluation that finishes after its trace was deleted stores nothing */
    it("records no result and stores no inputs", async () => {
      const { run, deps, offloaded, deleteTrace } = evaluated();
      deps.evaluations.executeForTrace.mockImplementation(async () => {
        deleteTrace();
        return VERDICT;
      });

      expect(await run()).toEqual([]);
      expect(offloaded).toEqual([]);
    });
  });

  describe("when the trace was deleted before the evaluation started", () => {
    it("never runs the evaluator", async () => {
      const { run, deps, deleteTrace } = evaluated();
      deleteTrace();

      expect(await run()).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });
  });
});

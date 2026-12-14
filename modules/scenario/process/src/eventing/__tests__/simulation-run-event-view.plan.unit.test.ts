import { SIMULATION_RUN_EVENT_TYPES } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { buildSimulationRunEventView } from "../simulation-run-execution-evolution.process.ts";

const queued = (data: Record<string, unknown>) =>
  buildSimulationRunEventView({
    type: SIMULATION_RUN_EVENT_TYPES.QUEUED,
    occurredAt: 1_000,
    data,
  } as never);

/** Cut S2: a suite pins its plan's models and its prompt target's mappings on the run it queues. */
describe("buildSimulationRunEventView", () => {
  describe("given a run a suite queued with plan models and prompt mappings", () => {
    it("carries the plan's models and the target's mappings to execution", () => {
      const view = queued({
        scenarioSetId: "__internal__suite_1__suite",
        target: {
          type: "prompt",
          referenceId: "prompt_1",
          scenarioMappings: { input: { type: "value", value: "hello" } },
        },
        metadata: { langwatch: { simulatorModel: "openai/gpt-5", actorId: "user_1" } },
      });

      expect(view.plan).toEqual({ simulatorModel: "openai/gpt-5" });
      expect(view.target).toEqual({
        type: "prompt",
        referenceId: "prompt_1",
        scenarioMappings: { input: { type: "value", value: "hello" } },
      });
    });
  });

  describe("given a run queued before the suite pinned either", () => {
    it("reads no plan and a target without mappings", () => {
      const view = queued({ target: { type: "http", referenceId: "agent_1" }, metadata: {} });

      expect(view.plan).toEqual({});
      expect(view.target).toEqual({ type: "http", referenceId: "agent_1" });
    });
  });

  describe("given a run a plan queued with its judge trace wait", () => {
    /** @scenario "A run plan's trace wait settings travel with each run it queues" */
    it("reads both settings back as the plan's, and drops a value outside its bounds", () => {
      const view = queued({
        target: { type: "http", referenceId: "agent_1" },
        metadata: { langwatch: { traceQuietPeriodMs: 12_000, traceWaitTimeoutMs: 90_000 } },
      });
      const outOfBounds = queued({
        target: { type: "http", referenceId: "agent_1" },
        metadata: { langwatch: { traceQuietPeriodMs: 61_000, traceWaitTimeoutMs: "90000" } },
      });

      expect(view.plan).toEqual({ traceQuietPeriodMs: 12_000, traceWaitTimeoutMs: 90_000 });
      expect(outOfBounds.plan).toEqual({});
    });
  });

  describe("given a run launched naming its simulator, judge and target models", () => {
    /** @scenario "A queued run carries its launch's model picks to the executing child" */
    it("reads all three back as the plan's, so the child runs on them", () => {
      const view = queued({
        target: { type: "prompt", referenceId: "prompt_1" },
        metadata: {
          langwatch: {
            simulatorModel: "openai/gpt-6-luna",
            judgeModel: "openai/gpt-6-luna",
            targetModel: "openai/gpt-6-luna",
          },
        },
      });

      expect(view.plan).toEqual({
        simulatorModel: "openai/gpt-6-luna",
        judgeModel: "openai/gpt-6-luna",
        targetModel: "openai/gpt-6-luna",
      });
    });
  });
});

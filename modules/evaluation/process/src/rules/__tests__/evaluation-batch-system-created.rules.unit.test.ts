/**
 * Which batch items carry the system-created mark: only while the evaluator runs topic clustering.
 * Spec: modules/monitor/specs/monitor-service.feature and
 * modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { buildMonitor } from "../../__tests__/support/evaluation-execution.fixtures.ts";
import { batchItemIsSystemCreated } from "../evaluation-batch.rules.ts";

const topicEvaluator = { config: { evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE, settings: {} } };
const judgeEvaluator = {
  config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Is it polite?" } },
};

function monitorOf(overrides: Record<string, unknown>) {
  return buildMonitor({ checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE, level: "batch", ...overrides });
}

describe("batchItemIsSystemCreated", () => {
  describe("given a system-created evaluation whose evaluator runs topic clustering", () => {
    /** @scenario "Results of the online evaluation the move created are not billed" */
    it("marks its items", () => {
      expect(
        batchItemIsSystemCreated(monitorOf({ systemCreated: true, evaluator: topicEvaluator })),
      ).toBe(true);
    });
  });

  describe("when a member edits the move's evaluator into a judge and leaves the monitor alone", () => {
    /** @scenario "A system-created evaluation a member repurposes is billed" */
    it("leaves its items unmarked, so they bill", () => {
      expect(
        batchItemIsSystemCreated(monitorOf({ systemCreated: true, evaluator: judgeEvaluator })),
      ).toBe(false);
    });
  });

  describe("given an evaluation a member created", () => {
    /** @scenario "Results of a topic clustering evaluation a member created are billed" */
    it("leaves its items unmarked", () => {
      expect(batchItemIsSystemCreated(monitorOf({ evaluator: topicEvaluator }))).toBe(false);
    });
  });
});

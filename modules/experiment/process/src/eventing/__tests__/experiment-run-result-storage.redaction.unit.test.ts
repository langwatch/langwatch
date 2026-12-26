/**
 * An evaluator or target error in an experiment run keeps no key text, whether the workbench
 * produced it or an SDK batch logged it.
 * @see modules/experiment/specs/experiment-error-redaction.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { withSafeErrorText } from "../../rules/experiment-cell-evaluator-error.rules.ts";
import {
  EXPERIMENT_RUN_EVENT_TYPES,
  EXPERIMENT_RUN_EVENT_VERSIONS,
} from "../../rules/experiment-run-event-types.rules.ts";
import type { EvaluatorResultEvent, TargetResultEvent } from "../experiment-run-events.process.ts";
import { ExperimentRunResultStorageMapProjection } from "../experiment-run-result-storage.projection.ts";

const KEY_REJECTED =
  "Error code: 401 - Incorrect API key provided: sk-proj-abcd************wxyz. You can find your API key at https://platform.openai.com/account/api-keys.";
const KEY_FRAGMENT = /sk-proj|abcd\*|\*wxyz/;

const projection = ExperimentRunResultStorageMapProjection.create({
  store: { append: async () => undefined },
});

const envelope = {
  id: "evt-1",
  aggregateId: "bold-jolly-bee",
  aggregateType: "experiment_run" as const,
  tenantId: createTenantId("project_test"),
  createdAt: 1_700_000_000_000,
  occurredAt: 1_700_000_000_000,
};

describe("given an experiment run whose judge provider rejects its key", () => {
  describe("when the evaluator's error is stored", () => {
    /** @scenario "A batch evaluation error is stored with its hint and no key text" */
    it("stores the hint and no key text", () => {
      const event: EvaluatorResultEvent = {
        ...envelope,
        type: EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT,
        version: EXPERIMENT_RUN_EVENT_VERSIONS.EVALUATOR_RESULT,
        data: {
          runId: "bold-jolly-bee",
          experimentId: "experiment_1",
          index: 0,
          targetId: "target-A",
          evaluatorId: "judge",
          status: "error",
          details: KEY_REJECTED,
        },
      };

      const row = projection.mapExperimentRunEvaluatorResult(event);

      expect(row.EvaluationDetails).toContain("Settings > Model Providers");
      expect(row.EvaluationDetails).not.toMatch(KEY_FRAGMENT);
    });
  });

  describe("when a code evaluator's own error naming order 401 is stored", () => {
    /** @scenario "An experiment files an evaluator's failure under the cause its answer names" */
    it("keeps the code's own message", () => {
      const details = "ValueError: order 401 has no items";
      const event: EvaluatorResultEvent = {
        ...envelope,
        type: EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT,
        version: EXPERIMENT_RUN_EVENT_VERSIONS.EVALUATOR_RESULT,
        data: {
          runId: "bold-jolly-bee",
          experimentId: "experiment_1",
          index: 0,
          targetId: "target-A",
          evaluatorId: "code",
          status: "error",
          errorType: "EvaluatorError",
          details,
          reason: "evaluator_error",
        },
      };

      expect(projection.mapExperimentRunEvaluatorResult(event).EvaluationDetails).toBe(details);
    });
  });

  describe("when a processed verdict is stored", () => {
    /** @scenario "A batch evaluation error is stored with its hint and no key text" */
    it("keeps the judge's explanation as it was written", () => {
      const explanation = "token count: 1234, max_token: 1024. Secret sauce: tomato.";
      const event: EvaluatorResultEvent = {
        ...envelope,
        type: EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT,
        version: EXPERIMENT_RUN_EVENT_VERSIONS.EVALUATOR_RESULT,
        data: {
          runId: "bold-jolly-bee",
          experimentId: "experiment_1",
          index: 0,
          targetId: "target-A",
          evaluatorId: "judge",
          status: "processed",
          details: explanation,
        },
      };

      expect(projection.mapExperimentRunEvaluatorResult(event).EvaluationDetails).toBe(explanation);
    });
  });

  describe("when a target's error is stored", () => {
    /** @scenario "A batch evaluation error is stored with its hint and no key text" */
    it("stores no key text", () => {
      const event: TargetResultEvent = {
        ...envelope,
        type: EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT,
        version: EXPERIMENT_RUN_EVENT_VERSIONS.TARGET_RESULT,
        data: {
          runId: "bold-jolly-bee",
          experimentId: "experiment_1",
          index: 0,
          targetId: "target-A",
          entry: {},
          error: KEY_REJECTED,
        },
      };

      expect(projection.mapExperimentRunTargetResult(event).TargetError).not.toMatch(KEY_FRAGMENT);
    });
  });

  describe("when the workbench cell streams the evaluator's error", () => {
    /** @scenario "A batch evaluation error is stored with its hint and no key text" */
    it("streams the hint and no key text", () => {
      const event = withSafeErrorText({
        type: "evaluator_result",
        rowIndex: 0,
        targetId: "target-A",
        evaluatorId: "judge",
        result: {
          status: "error",
          error_type: "EvaluatorError",
          details: KEY_REJECTED,
          traceback: [],
        },
      });

      expect(JSON.stringify(event)).not.toMatch(KEY_FRAGMENT);
      expect(JSON.stringify(event)).toContain("Settings > Model Providers");
    });
  });
});

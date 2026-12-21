/**
 * The PII evaluation result made from the model's answer.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { piiEvaluationResultOf } from "../pii-evaluation-on-model.rules.ts";

const FINDING = { entity_type: "PERSON", score: 0.9, start: 0, end: 4 };

describe("piiEvaluationResultOf", () => {
  describe("when the meter could not record the check's priced fact", () => {
    /** @scenario "A PII charge the meter could not record is not reported as a cost" */
    it("carries no cost", () => {
      const result = piiEvaluationResultOf({
        answer: { kind: "answered", findings: [FINDING], anonymized: undefined },
        minThreshold: 0.5,
      });

      expect(result).toMatchObject({ status: "processed", score: 1, passed: false });
      expect(result).not.toHaveProperty("cost");
    });
  });
});

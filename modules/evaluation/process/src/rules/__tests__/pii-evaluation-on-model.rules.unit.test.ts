/**
 * The PII evaluation result made from the model's answer.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import {
  piiEvaluationResultOf,
  piiEvaluatorAvailabilityOf,
} from "../pii-evaluation-on-model.rules.ts";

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

describe("piiEvaluatorAvailabilityOf", () => {
  describe("when the organization has no payer for PII checks", () => {
    /** @scenario "The picker says how to turn the PII evaluator on" */
    it.each([
      { reason: "price_not_accepted", href: "/settings/data-privacy" },
      { reason: "not_chargeable", href: expect.stringMatching(/^mailto:/) },
    ] as const)("links a $reason refusal to where it is turned on", ({ reason, href }) => {
      const { unavailable } = piiEvaluatorAvailabilityOf({ kind: "not_paid", reason });

      expect(unavailable?.link?.href).toEqual(href);
      expect(unavailable?.upgrade).toBeUndefined();
    });
  });
});

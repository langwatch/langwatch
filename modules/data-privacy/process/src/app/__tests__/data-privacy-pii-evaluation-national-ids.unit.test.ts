/**
 * @vitest-environment node
 * National ID numbers a check finds by check digit, beside the PII model's own findings.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";

/** An emoji first, so a code point offset differs from a UTF-16 one. */
const TEXT = "🙂 ana@example.com Aadhaar 2345 6789 0124 CPF 123.456.789-09";

const CHECK = {
  projectId: "project-1",
  text: TEXT,
  entities: ["email_address", "in_aadhaar", "br_cpf"],
  minThreshold: 0.5,
} as const;

describe("given an evaluator text holding national ID numbers the model does not know", () => {
  describe("when the check asks for Aadhaar and CPF numbers", () => {
    /** @scenario "A check-digit-valid Aadhaar number and CPF the model missed are findings" */
    it("adds each as a finding of score 1 in code points and masks it", async () => {
      const org = await dataPrivacyOverMemory();

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({
        kind: "answered",
        priceUsd: expect.any(Number),
        findings: [
          { entity_type: "EMAIL_ADDRESS", score: 1, start: 2, end: 17 },
          { entity_type: "IN_AADHAAR", score: 1, start: 26, end: 40 },
          { entity_type: "BR_CPF", score: 1, start: 45, end: 59 },
        ],
        anonymized: "🙂 <EMAIL_ADDRESS> Aadhaar <IN_AADHAAR> CPF <BR_CPF>",
      });
    });
  });

  describe("when the check asks only for email addresses", () => {
    /** @scenario "A national ID the check did not ask for is not added" */
    it("answers with the model's findings alone", async () => {
      const org = await dataPrivacyOverMemory();

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, entities: ["email_address"] });

      expect(answer).toEqual({
        kind: "answered",
        priceUsd: expect.any(Number),
        findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 2, end: 17 }],
        anonymized: "🙂 <EMAIL_ADDRESS> Aadhaar 2345 6789 0124 CPF 123.456.789-09",
      });
    });
  });

  describe("when the numbers fail their check digits", () => {
    /** @scenario "A number that fails its check digit is not a national ID finding" */
    it("answers with the model's findings alone", async () => {
      const org = await dataPrivacyOverMemory();
      const text = "ana@example.com ref 2345 6789 0125 and 529.982.247-26";

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      expect(answer).toEqual({
        kind: "answered",
        priceUsd: expect.any(Number),
        findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 0, end: 15 }],
        anonymized: "<EMAIL_ADDRESS> ref 2345 6789 0125 and 529.982.247-26",
      });
    });
  });
});

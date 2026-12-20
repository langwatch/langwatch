import { describe, expect, it } from "vitest";

import { savedSettingsForEditing } from "../saved-evaluator-settings.ts";

describe("savedSettingsForEditing", () => {
  describe("when a PII check saved before the CPF switch is opened", () => {
    it("reads Aadhaar, CPF and the national IDs on and keeps what it turned off", () => {
      const settings = savedSettingsForEditing({
        evaluatorType: "presidio/pii_detection",
        settings: { entities: { in_aadhaar: false, person: false }, min_threshold: 0.7 },
      });

      expect(settings.min_threshold).toBe(0.7);
      expect(settings.entities).toMatchObject({
        in_aadhaar: true,
        br_cpf: true,
        es_nif: true,
        person: false,
      });
    });
  });

  describe("when a PII check saved with the CPF switch is opened", () => {
    it("keeps its own Aadhaar choice", () => {
      const settings = savedSettingsForEditing({
        evaluatorType: "presidio/pii_detection",
        settings: { entities: { in_aadhaar: false, br_cpf: true } },
      });

      expect(settings.entities).toMatchObject({ in_aadhaar: false, br_cpf: true });
    });
  });

  describe("when another check is opened", () => {
    it("returns its settings as saved", () => {
      const saved = { entities: { in_aadhaar: false } };

      expect(
        savedSettingsForEditing({ evaluatorType: "langevals/exact_match", settings: saved }),
      ).toBe(saved);
    });
  });
});

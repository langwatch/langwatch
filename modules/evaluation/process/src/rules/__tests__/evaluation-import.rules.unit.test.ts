/** @see modules/evaluation/specs/evaluation-import.feature */
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { evaluationImportBatches } from "../evaluation-import.rules.ts";

const evaluations = (count: number, details = ""): ReportEvaluationCommandData[] =>
  Array.from({ length: count }, (_, index) => ({
    tenantId: "project-1",
    evaluationId: `evaluation-${index}`,
    evaluatorId: "tone",
    evaluatorType: "custom",
    status: "processed",
    details,
    occurredAt: 1_700_000_000_000,
  }));

describe("given more evaluations than one command carries", () => {
  describe("when they are cut into commands", () => {
    /** @scenario "A large import is sent in commands the queue can carry" */
    it("keeps each within both bounds, and every evaluation once in order", () => {
      const many = evaluations(2_500);
      const long = evaluations(3, "x".repeat(1_900_000));

      expect(evaluationImportBatches(many).map((batch) => batch.length)).toEqual([
        1_000, 1_000, 500,
      ]);
      expect(evaluationImportBatches(many).flat()).toEqual(many);
      expect(evaluationImportBatches(long).map((batch) => batch.length)).toEqual([2, 1]);
      expect(evaluationImportBatches([])).toEqual([]);
    });
  });
});

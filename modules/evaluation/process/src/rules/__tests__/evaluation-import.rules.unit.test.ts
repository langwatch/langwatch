/** @see modules/evaluation/specs/evaluation-import.feature */
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { ImportEvaluationsCommand } from "../../eventing/evaluation-import.commands.ts";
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

    /** @scenario "Evaluations of many weeks are sent in several commands" */
    it("lets none cover more than fifty weeks", () => {
      const weekly = evaluations(120).map((evaluation, week) => ({
        ...evaluation,
        occurredAt: evaluation.occurredAt - week * 7 * 24 * 60 * 60 * 1000,
      }));

      expect(evaluationImportBatches(weekly).map((batch) => batch.length)).toEqual([50, 50, 20]);
      expect(evaluationImportBatches(weekly).flat()).toEqual(weekly);
    });
  });
});

describe("given the same evaluations sent twice", () => {
  describe("when their commands are queued", () => {
    /** @scenario "Evaluations sent twice at once count once" */
    it("puts both on one lane, whenever each was sent", () => {
      const laneOf = (first: string, occurredAt: number) =>
        ImportEvaluationsCommand.getGroupKey({
          tenantId: "project-1",
          batchId: `${first}-${occurredAt}`,
          occurredAt,
          evaluations: evaluations(1).map((each) => ({ ...each, evaluationId: first })),
        });
      const ids = Array.from({ length: 20 }, (_, index) => `evaluation-${index}`);

      expect(ids.map((id) => laneOf(id, 1))).toEqual(ids.map((id) => laneOf(id, 2)));
      expect(new Set(ids.map((id) => laneOf(id, 1))).size).toBeGreaterThan(1);
    });
  });
});

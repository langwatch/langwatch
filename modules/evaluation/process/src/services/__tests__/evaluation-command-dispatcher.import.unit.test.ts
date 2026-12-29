/** @see modules/evaluation/specs/evaluation-import.feature */
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ImportEvaluationsCommand } from "../../eventing/evaluation-import.commands.ts";
import { EvaluationCommandDispatcherService } from "../evaluation-command-dispatcher.service.ts";

type Commands = Parameters<EvaluationCommandDispatcherService["connect"]>[0];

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

/** The evaluations of each command the dispatcher queues for them. */
async function commandsFor(
  sent: readonly ReportEvaluationCommandData[],
): Promise<ReportEvaluationCommandData[][]> {
  const queued: ReportEvaluationCommandData[][] = [];
  const dispatcher = EvaluationCommandDispatcherService.create();
  dispatcher.connect(
    createApiFixture<Commands>({
      importEvaluations: createApiFixture<Commands["importEvaluations"]>({
        send: async (command) => void queued.push([...command.evaluations]),
      }),
    }),
  );
  await dispatcher.importEvaluations({ projectId: "project-1", evaluations: sent });
  return queued;
}

describe("given more evaluations than one command carries", () => {
  describe("when they are cut into commands", () => {
    /** @scenario "A large import is sent in commands the queue can carry" */
    it("keeps each within both bounds, and every evaluation once in order", async () => {
      const many = evaluations(2_500);
      const long = evaluations(3, "x".repeat(1_900_000));

      const cut = await commandsFor(many);
      expect(cut.map((batch) => batch.length)).toEqual([1_000, 1_000, 500]);
      expect(cut.flat()).toEqual(many);
      expect((await commandsFor(long)).map((batch) => batch.length)).toEqual([2, 1]);
      expect(await commandsFor([])).toEqual([]);
    });

    /** @scenario "Evaluations of many weeks are sent in several commands" */
    it("lets none cover more than fifty weeks", async () => {
      const weekly = evaluations(120).map((evaluation, week) => ({
        ...evaluation,
        occurredAt: evaluation.occurredAt - week * 7 * 24 * 60 * 60 * 1000,
      }));

      const cut = await commandsFor(weekly);
      expect(cut.map((batch) => batch.length)).toEqual([50, 50, 20]);
      expect(cut.flat()).toEqual(weekly);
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

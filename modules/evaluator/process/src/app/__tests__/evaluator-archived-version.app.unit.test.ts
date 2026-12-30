/**
 * @vitest-environment node
 * An archived evaluator runs no version row: every path that reads a version refuses it or keeps
 * the stored row, as the latest-version path always did.
 * @see modules/evaluator/specs/evaluator-versioning.feature
 */
import type { StudioClientEvent } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { evaluatorOverMemory } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";

const projectId = "project-1";
const caller = { type: "user", id: "user_ada" } as const;

function codeConfig(code: string) {
  return {
    code,
    inputs: [{ identifier: "output", type: "str" }],
    outputs: [{ identifier: "passed", type: "bool" }],
  };
}

/** A code evaluator at version 1 and 2, production on 1, then archived. */
async function archivedCodeEvaluator() {
  const ran: StudioClientEvent[] = [];
  const evaluators = evaluatorOverMemory({
    workflows: {
      enrichStudioEvent: async ({ event }) => event,
      executeStudioEventSync: async ({ event }) => {
        ran.push(event);
        return { status: "success", result: { passed: true } };
      },
    },
  });
  const created = await evaluators.create({
    id: "evaluator_code",
    projectId,
    name: "Judge",
    slug: "judge",
    type: "code",
    config: codeConfig("version one"),
    caller,
  });
  await evaluators.update({
    id: created.id,
    projectId,
    data: { config: codeConfig("version two") },
    caller,
  });
  await evaluators.assignLabel({
    projectId,
    evaluatorId: created.id,
    label: "production",
    version: 1,
    caller,
  });
  const archived = await evaluators.archive({ id: created.id, projectId, caller });
  return { evaluators, archived, ran };
}

describe("given an archived code evaluator with two versions", () => {
  describe("when its code is run at a version", () => {
    /** @scenario An archived evaluator runs no version */
    it("runs no code and answers an error", async () => {
      const { evaluators, ran } = await archivedCodeEvaluator();

      const result = await evaluators.executeCode({
        projectId,
        evaluatorId: "evaluator_code",
        version: 1,
        data: { output: "hi" },
      });

      expect(result.status).toBe("error");
      expect(ran).toEqual([]);
    });
  });

  describe("when it is resolved for a run at a label", () => {
    /** @scenario An archived evaluator runs no version */
    it("refuses as not found", async () => {
      const { evaluators } = await archivedCodeEvaluator();

      await expect(
        evaluators.resolveForExecution({ projectId, idOrSlug: "judge:production" }),
      ).rejects.toMatchObject({ code: "evaluator_not_found" });
      await expect(
        evaluators.resolveForExecution({ projectId, idOrSlug: "judge" }),
      ).rejects.toMatchObject({ code: "evaluator_not_found" });
    });
  });

  describe("when a monitor reads it at its label", () => {
    /** @scenario An archived evaluator runs no version */
    it("keeps the stored row with no version", async () => {
      const { evaluators, archived } = await archivedCodeEvaluator();

      const read = await evaluators.atLabelOrLatest({ evaluator: archived, label: "production" });
      const latest = await evaluators.atLabelOrLatest({ evaluator: archived, label: null });

      expect(read).toMatchObject({ config: archived.config, version: null });
      expect(latest).toMatchObject({ config: archived.config, version: null });
    });
  });
});

/**
 * A retired evaluator id in the app and over REST: refused for a new evaluator, kept by a copy.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { LANGUAGE_DETECTION } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { evaluatorOverMemory } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";

const projectId = "project-1";
const caller = { type: "user", id: "user_ada" } as const;
const retired = { evaluatorType: LANGUAGE_DETECTION, expected_language: "FR" };
const input = { projectId, name: "French only", type: "evaluator", caller } as const;

/** A row that names the retired id, as an earlier release left it. */
async function withStoredCheck() {
  const evaluators = evaluatorOverMemory();
  const config = { evaluatorType: "langevals/exact_match", settings: {} };
  await evaluators.create({ ...input, id: "french", slug: "french", config });
  await evaluators.update({ id: "french", projectId, data: { config: retired }, caller });
  return evaluators;
}

describe("a retired evaluator id", () => {
  describe("when a new evaluator names it", () => {
    /** @scenario "A retired evaluator cannot be saved as a new one" */
    it.each(["create", "createWithDefaults", "createWithResolvedDefaults"] as const)(
      "is refused by %s, naming the template to use",
      async (operation) => {
        const evaluators = evaluatorOverMemory();

        await expect(
          evaluators[operation]({
            ...input,
            id: "new",
            config: retired,
            resolved: { defaultModel: null, embeddingsModel: null },
          } as never),
        ).rejects.toMatchObject({
          code: "evaluator_invalid_type",
          httpStatus: 400,
          message: expect.stringContaining("Replies in the right language"),
        });
        expect(await evaluators.findById({ id: "new", projectId })).toBeFalsy();
      },
    );
  });

  describe("when a check saved before is copied", () => {
    /** @scenario "A retired evaluator cannot be saved as a new one" */
    it("keeps the id and its settings", async () => {
      const evaluators = await withStoredCheck();

      const copy = await evaluators.copy({
        evaluatorId: "french",
        sourceProjectId: projectId,
        projectId: "project-2",
        newEvaluatorId: "copy",
        actorId: "user_ada",
      } as never);

      expect(copy).toMatchObject({ config: retired });
    });
  });

  describe("when a check saved before is called by its slug", () => {
    /** @scenario "A language is kept wherever a run reads it from" */
    it("runs with the settings at the top level of its config", async () => {
      const evaluators = await withStoredCheck();

      const resolved = await evaluators.resolveForExecution({ idOrSlug: "french", projectId });

      expect(resolved).toMatchObject({
        checkType: LANGUAGE_DETECTION,
        settings: { expected_language: "FR" },
      });
    });
  });
});

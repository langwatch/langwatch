/**
 * @vitest-environment node
 * @see modules/ops/specs/model-shutdown-mail.feature
 */
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const caller = { type: "user", id: "user_ada" } as const;

describe("given saved evaluators with and without a model of their own", () => {
  describe("when what runs on the project's default models is read", () => {
    /** @scenario "The saved evaluators without a model of their own are read per project" */
    it("answers the judge that names none", async () => {
      const { app } = createEvaluatorTestApp();
      const saved = [
        {
          id: "judge_default",
          evaluatorType: "langevals/llm_boolean",
          settings: { prompt: "Ok?" },
        },
        {
          id: "judge_own",
          evaluatorType: "langevals/llm_boolean",
          settings: { prompt: "Ok?", model: "openai/gpt-6-luna" },
        },
        { id: "rules", evaluatorType: "langevals/basic", settings: { rules: [] } },
      ];
      for (const { id, ...config } of saved) {
        await app.create({ id, projectId, name: id, type: "evaluator", config, caller });
      }

      const found = await app.findOnDefaultModel({ projectId });

      expect(found).toEqual([
        {
          evaluatorId: "judge_default",
          name: "judge_default",
          usesChatModel: true,
          usesEmbeddingsModel: false,
        },
      ]);
    });
  });
});

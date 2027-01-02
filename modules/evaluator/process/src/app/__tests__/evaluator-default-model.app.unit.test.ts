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
        { id: "judge_flat", evaluatorType: "langevals/llm_boolean", model: "openai/gpt-6-luna" },
        { id: "rules", evaluatorType: "langevals/basic", settings: { rules: [] } },
      ];
      for (const { id, ...config } of saved) {
        await app.create({ id, projectId, name: id, type: "evaluator", config, caller });
      }

      const found = await app.findOnDefaultModel({ projectId });

      expect(found).toEqual([
        {
          evaluatorId: "judge_default",
          isLatest: true,
          labels: [],
          otherLabels: [],
        },
      ]);
    });

    /** @scenario "The saved evaluators without a model of their own are read per project" */
    it("answers a judge whose labelled version names none, and which labels do", async () => {
      const { app } = createEvaluatorTestApp();
      const config = (model?: string) => ({
        evaluatorType: "langevals/llm_boolean",
        settings: { prompt: "Ok?", ...(model ? { model } : {}) },
      });
      const id = "judge";
      await app.create({
        id,
        projectId,
        name: id,
        type: "evaluator",
        config: config(),
        caller,
      });
      await app.update({ id, projectId, data: { config: config("openai/gpt-6-luna") }, caller });
      await app.assignLabel({ projectId, evaluatorId: id, label: "production", version: 1 });
      await app.assignLabel({ projectId, evaluatorId: id, label: "staging", version: 2 });

      expect(await app.findOnDefaultModel({ projectId })).toEqual([
        { evaluatorId: id, isLatest: false, labels: ["production"], otherLabels: ["staging"] },
      ]);
    });
  });
});

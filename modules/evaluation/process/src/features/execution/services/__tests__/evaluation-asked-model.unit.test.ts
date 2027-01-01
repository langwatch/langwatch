/** @see modules/evaluation/specs/online-evaluation-budgets.feature */
import { describe, expect, it, vi } from "vitest";

import { EvaluationRetiredEvaluatorService } from "../evaluation-retired-evaluator.service.ts";

const NORMAL = "openai/gpt-5-mini";
const OWN = "anthropic/claude-haiku-4-5";

/** A project that calls `callable`, whose own provider offers {@link OWN}. */
function setup({ callable, movedFrom = [] }: { callable: string[]; movedFrom?: string[] }) {
  const findRetiredTypes = vi.fn(async () => movedFrom);
  const service = EvaluationRetiredEvaluatorService.create({
    evaluators: { findRetiredTypes },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    projectModels: { findModelToCall: async () => NORMAL },
    llmJudge: {
      isLangevalsAzure: async () => false,
      chatModelsOf: () => ({
        canCall: async (model) => callable.includes(model),
        findOwn: async () => [OWN],
      }),
    },
    modelEnvResolver: { resolveForEvaluator: vi.fn() },
    isSaas: true,
  });
  const asked = (check: { evaluatorId?: string; settings?: Record<string, unknown> } = {}) =>
    service.askedModelOf({
      projectId: "project-1",
      evaluatorType: "langevals/llm_boolean",
      settings: { prompt: "Is the answer polite?" },
      ...check,
    });
  return { asked, findRetiredTypes };
}

describe("the model a judge saved without one is budgeted on", () => {
  /** @scenario "A moved check is budgeted on the model of the project's own provider it asks" */
  it("is the project's own provider's where the default cannot be called and it was moved", async () => {
    const { asked } = setup({ callable: [OWN], movedFrom: ["lingua/language_detection"] });

    expect(await asked({ evaluatorId: "evaluator-1" })).toEqual({ model: OWN });
  });

  it.each([{ evaluatorId: "evaluator-1" }, {}])(
    "stays the project's default for a judge a member wrote, saved as %o",
    async (check) => {
      const { asked } = setup({ callable: [OWN] });

      expect(await asked(check)).toEqual({ model: NORMAL });
    },
  );

  it("is none for a moved check with no model to ask", async () => {
    const { asked } = setup({ callable: [], movedFrom: ["lingua/language_detection"] });

    expect(await asked({ evaluatorId: "evaluator-1" })).toEqual({});
  });

  it("reads no history where the default can be called or the judge names its model", async () => {
    const { asked, findRetiredTypes } = setup({ callable: [NORMAL, OWN] });

    expect(await asked({ evaluatorId: "evaluator-1" })).toEqual({ model: NORMAL });
    const settings = { model: OWN };
    expect(await asked({ evaluatorId: "evaluator-1", settings })).toEqual({ model: OWN });
    expect(findRetiredTypes).not.toHaveBeenCalled();
  });
});

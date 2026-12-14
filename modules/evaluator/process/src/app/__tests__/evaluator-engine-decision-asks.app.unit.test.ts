/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import type { DecisionAsks } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const ada = { type: "user", id: "user_ada" } as const;
const DECISION_MODEL = "langwatch/instant-evals";
const TONE = { id: "tone", kind: "boolean", instructions: "Is the reply polite?" } as const;
const REASONS: NonNullable<DecisionAsks["reasons"]> = {
  options: [
    { name: "wrong_order", description: "The agent changed the wrong order" },
    { name: "rude", description: "The agent was rude" },
  ],
  askWhen: "fail",
};
const ASKS: DecisionAsks = { questions: [TONE], reasons: REASONS };

type App = ReturnType<typeof createEvaluatorTestApp>["app"];

function judgeConfig({
  evaluatorType = "langevals/llm_boolean",
  model = DECISION_MODEL,
  prompt = "Return false when the order was handled wrongly",
}: { evaluatorType?: string; model?: string; prompt?: string } = {}) {
  return { evaluatorType, settings: { model, prompt } };
}

function createJudge(
  app: App,
  {
    config = judgeConfig(),
    decisionAsks = ASKS,
  }: { config?: Record<string, unknown>; decisionAsks?: DecisionAsks } = {},
) {
  return app.create({
    id: "evaluator_d",
    projectId,
    name: "Handled",
    type: "evaluator",
    config,
    caller: ada,
    decisionAsks,
  });
}

async function refusalOf(save: Promise<unknown>): Promise<HandledError> {
  const error = await save.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!HandledError.isHandled(error))
    throw new Error(`expected a handled refusal, got ${String(error)}`);
  return error;
}

const DECISION_ASKING = {
  kind: "decision",
  resultType: "pass_fail",
  questions: [TONE],
  reasons: REASONS,
};

describe("Feature: A decision model judge's questions and reasons are saved on its engine", () => {
  describe("given a project with release_online_evaluations_foundations on", () => {
    describe("when a user saves a pass/fail judge on a decision model with a question and reasons", () => {
      /** @scenario Questions and reasons are saved on a decision model judge's engine */
      it("records them, keeps them on a save that does not name them, and clears them on null", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });

        const created = await createJudge(app);
        const edited = await app.update({
          id: "evaluator_d",
          projectId,
          data: { config: judgeConfig({ prompt: "Was the order handled right?" }) },
          caller: ada,
        });
        const cleared = await app.update({
          id: "evaluator_d",
          projectId,
          data: {},
          caller: ada,
          decisionAsks: null,
        });

        expect(created.engine).toEqual(DECISION_ASKING);
        expect(edited.engine).toEqual(DECISION_ASKING);
        expect(cleared.engine).toEqual({ kind: "decision", resultType: "pass_fail" });
      });
    });

    describe("when a user moves the judge to a score without naming its questions and reasons", () => {
      /** @scenario Questions and reasons are saved on a decision model judge's engine */
      it("keeps the questions and drops the reasons, since a score judge never fails", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        await createJudge(app);

        const scored = await app.update({
          id: "evaluator_d",
          projectId,
          data: { config: judgeConfig({ evaluatorType: "langevals/llm_score" }) },
          caller: ada,
        });

        expect(scored.engine).toEqual({ kind: "decision", resultType: "score", questions: [TONE] });
      });
    });

    describe("when a user moves the judge off its decision model", () => {
      /** @scenario A stored decision engine keeps its questions while its model stays a decision model */
      it("records the LLM judge engine without them", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        await createJudge(app);

        const moved = await app.update({
          id: "evaluator_d",
          projectId,
          data: { config: judgeConfig({ model: "openai/gpt-6-luna" }) },
          caller: ada,
        });

        expect(moved.engine).toEqual({ kind: "llm_judge", resultType: "pass_fail" });
      });
    });

    describe("when a user saves them on a judge on another model, or on a code evaluator", () => {
      /** @scenario Questions and reasons on a judge that is not on a decision model are refused */
      it("refuses both saves as a validation error on decisionAsks", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });

        const otherModel = await refusalOf(
          createJudge(app, { config: judgeConfig({ model: "openai/gpt-6-luna" }) }),
        );
        const exactMatch = await refusalOf(
          createJudge(app, { config: { evaluatorType: "langevals/exact_match" } }),
        );

        for (const refusal of [otherModel, exactMatch]) {
          expect(refusal.code).toBe("validation_error");
          expect(refusal.meta.fieldErrors).toEqual({ decisionAsks: [refusal.message] });
        }
        expect(await app.getAll({ projectId })).toHaveLength(0);
      });
    });

    describe("when a user saves invalid questions or reasons", () => {
      /** @scenario Invalid questions and reasons are refused */
      it("refuses each save as a validation error on decisionAsks", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        const refusals = await Promise.all(
          [
            createJudge(app, {
              config: judgeConfig({ evaluatorType: "langevals/llm_score" }),
              decisionAsks: { reasons: REASONS },
            }),
            createJudge(app, { decisionAsks: { questions: [{ ...TONE, id: "reason" }] } }),
            createJudge(app, { decisionAsks: { questions: [TONE, TONE] } }),
            createJudge(app, {
              decisionAsks: {
                reasons: { options: [{ name: "other", description: "" }], askWhen: "fail" },
              },
            }),
            createJudge(app, {
              decisionAsks: {
                questions: [
                  {
                    id: "effort",
                    kind: "score",
                    instructions: "Effort?",
                    range: { min: 0, max: 20 },
                  },
                ],
              },
            }),
          ].map(refusalOf),
        );

        expect(refusals.map((refusal) => refusal.code)).toEqual(Array(5).fill("validation_error"));
        expect(refusals.map((refusal) => Object.keys(refusal.meta.fieldErrors ?? {}))).toEqual(
          Array(5).fill(["decisionAsks"]),
        );
      });
    });
  });

  describe("given a project with release_online_evaluations_foundations off", () => {
    describe("when a user saves a decision model judge with reasons", () => {
      /** @scenario Questions and reasons are refused while the project records no engine */
      it("refuses the save, so they are never silently dropped", async () => {
        const { app } = createEvaluatorTestApp({ foundations: false });

        const refusal = await refusalOf(createJudge(app, { decisionAsks: { reasons: REASONS } }));

        expect(refusal.code).toBe("validation_error");
        expect(refusal.meta.fieldErrors).toEqual({ decisionAsks: [refusal.message] });
      });
    });
  });
});

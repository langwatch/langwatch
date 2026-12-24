/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const ada = { type: "user", id: "user_ada" } as const;
const MODEL = "openai/gpt-6-luna";
const SOLVED = { name: "solved", description: "The agent solved it" };
const UNSOLVED = { name: "unsolved", description: "The agent did not solve it" };

type App = ReturnType<typeof createEvaluatorTestApp>["app"];

function categoryConfig({
  prompt = "Did the agent solve the problem?",
  categories = [SOLVED, UNSOLVED],
}: { prompt?: string; categories?: { name: string; description: string }[] } = {}) {
  return {
    evaluatorType: "langevals/llm_category",
    settings: { model: MODEL, prompt, categories },
  };
}

function booleanConfig() {
  return { evaluatorType: "langevals/llm_boolean", settings: { model: MODEL, prompt: "Rude?" } };
}

function createCategoryJudge(app: App, failOn?: string[]) {
  return app.create({
    id: "evaluator_c",
    projectId,
    name: "Solved",
    type: "evaluator",
    config: categoryConfig(),
    caller: ada,
    ...(failOn ? { failOn } : {}),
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

async function versionEngines(app: App, evaluatorId: string) {
  const { versions } = await app.listVersions({ projectId, evaluatorId });
  return versions.map((row) => [row.version, row.engine]);
}

describe("Feature: The engine an evaluator judges with, failing answers", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    describe("when a user creates a category judge marking unsolved as failing", () => {
      /** @scenario A judge saved with failing answers keeps them on its engine */
      it("records failOn on the evaluator and its first version", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });
        const created = await createCategoryJudge(app, ["unsolved"]);

        const engine = { kind: "llm_judge", resultType: "category", failOn: ["unsolved"] };
        expect(created.engine).toEqual(engine);
        expect(await versionEngines(app, "evaluator_c")).toEqual([[1, engine]]);
      });
    });

    describe("when the API creates a judge with failOn or with extra questions", () => {
      /** @scenario A judge created with default models keeps its failing answers and extra questions */
      it("records both on the engine", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });
        const question = { id: "tone", kind: "boolean", instructions: "Is it polite?" } as const;

        const failing = await app.createWithResolvedDefaults({
          projectId,
          name: "Solved",
          config: categoryConfig(),
          caller: ada,
          failOn: ["unsolved"],
        });
        const asking = await app.createWithResolvedDefaults({
          projectId,
          name: "Handled",
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model: "langwatch/instant-evals", prompt: "Was it handled?" },
          },
          caller: ada,
          decisionAsks: { questions: [question] },
        });

        expect(failing.engine).toMatchObject({ kind: "llm_judge", failOn: ["unsolved"] });
        expect(asking.engine).toMatchObject({ kind: "decision", questions: [question] });
      });
    });

    describe("when the user edits the prompt without sending failOn, then drops the category", () => {
      /** @scenario A save that does not name the failing answers keeps those the judge can still give */
      it("keeps unsolved while the judge can answer it, and drops it once it cannot", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });
        await createCategoryJudge(app, ["unsolved"]);
        await app.update({
          id: "evaluator_c",
          projectId,
          data: { config: categoryConfig({ prompt: "Was the problem solved?" }) },
          caller: ada,
        });
        await app.update({
          id: "evaluator_c",
          projectId,
          data: {
            config: categoryConfig({
              categories: [SOLVED, { name: "partly", description: "Partly" }],
            }),
          },
          caller: ada,
        });

        expect(await versionEngines(app, "evaluator_c")).toEqual([
          [3, { kind: "llm_judge", resultType: "category" }],
          [2, { kind: "llm_judge", resultType: "category", failOn: ["unsolved"] }],
          [1, { kind: "llm_judge", resultType: "category", failOn: ["unsolved"] }],
        ]);
      });
    });

    describe("when a user saves a pass/fail judge with failOn cleared", () => {
      /** @scenario Sending no failing answers clears them */
      it("records the judge engine with no failOn", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });
        await app.create({
          id: "evaluator_b",
          projectId,
          name: "Rude",
          type: "evaluator",
          config: booleanConfig(),
          caller: ada,
          failOn: ["true"],
        });
        const updated = await app.update({
          id: "evaluator_b",
          projectId,
          data: {},
          caller: ada,
          failOn: null,
        });

        expect(updated.engine).toEqual({ kind: "llm_judge", resultType: "pass_fail" });
      });
    });

    describe("when a user saves a category judge with an answer its categories do not list", () => {
      /** @scenario failOn naming an answer the judge cannot give is refused */
      it("refuses the save as a validation error on failOn and saves nothing", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });

        const refusal = await refusalOf(createCategoryJudge(app, ["maybe"]));

        expect(refusal.code).toBe("validation_error");
        expect(refusal.message).toContain("maybe");
        expect(refusal.message).toContain("solved, unsolved");
        expect(refusal.meta.fieldErrors).toEqual({ failOn: [refusal.message] });
        expect(await app.getAll({ projectId })).toHaveLength(0);
      });
    });

    describe("when a user saves a score judge or an exact match check with failOn", () => {
      /** @scenario failOn on a judge with no answers or on another engine is refused */
      it("refuses both saves", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });
        const save = (config: Record<string, unknown>) =>
          app.create({
            id: "evaluator_x",
            projectId,
            name: "X",
            type: "evaluator",
            config,
            caller: ada,
            failOn: ["0"],
          });

        const score = await refusalOf(
          save({
            evaluatorType: "langevals/llm_score",
            settings: { model: MODEL, prompt: "Rate" },
          }),
        );
        const exact = await refusalOf(save({ evaluatorType: "langevals/exact_match" }));

        expect(score.code).toBe("validation_error");
        expect(score.message).toBe("A score judge has no answers to mark as failing.");
        expect(exact.message).toBe("Only an LLM judge marks answers as failing.");
      });
    });

    describe("when a user saves a category judge that lists no categories with failOn smalltalk", () => {
      /** @scenario failOn naming an answer the judge cannot give is refused */
      it("accepts it, since the judge answers with the catalogue's default categories", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });

        const created = await app.create({
          id: "evaluator_d",
          projectId,
          name: "Topic",
          type: "evaluator",
          config: { evaluatorType: "langevals/llm_category", settings: { prompt: "Classify" } },
          caller: ada,
          failOn: ["smalltalk"],
        });

        expect(created.engine).toEqual({
          kind: "llm_judge",
          resultType: "category",
          failOn: ["smalltalk"],
        });
      });
    });

    describe("when a user marks both pass/fail answers as failing", () => {
      /** @scenario failOn that marks every answer is refused */
      it("refuses the save", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });

        const refusal = await refusalOf(
          app.create({
            id: "evaluator_b",
            projectId,
            name: "Rude",
            type: "evaluator",
            config: booleanConfig(),
            caller: ada,
            failOn: ["true", "false"],
          }),
        );

        expect(refusal.message).toContain("could never pass");
      });
    });
  });

  describe("given a project with release_online_evaluations_editor off", () => {
    describe("when a user saves a pass/fail judge with failOn", () => {
      /** @scenario failOn is refused while the project records no engine */
      it("refuses the save instead of dropping the failing answers", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: false });

        const refusal = await refusalOf(
          app.create({
            id: "evaluator_b",
            projectId,
            name: "Rude",
            type: "evaluator",
            config: booleanConfig(),
            caller: ada,
            failOn: ["true"],
          }),
        );

        expect(refusal.code).toBe("validation_error");
        expect(refusal.message).toContain("online evaluations");
      });
    });

    describe("when a user clears the failing answers a judge saved while it was on", () => {
      /** @scenario failOn is refused while the project records no engine */
      it("refuses the clear instead of acknowledging a save that keeps them", async () => {
        let editorFlag = true;
        const { app } = createEvaluatorTestApp({
          flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => editorFlag }),
        });
        await createCategoryJudge(app, ["unsolved"]);
        editorFlag = false;

        const refusal = await refusalOf(
          app.update({ id: "evaluator_c", projectId, data: {}, caller: ada, failOn: null }),
        );

        expect(refusal.code).toBe("validation_error");
        expect(refusal.message).toContain("online evaluations");
      });
    });

    describe("when the evaluate API resolves a judge saved with failing answers", () => {
      /** @scenario The evaluate API and guardrails read the judge's failing answers too */
      it("hands the run the judge engine with its failing answers, and none without them", async () => {
        const { app } = createEvaluatorTestApp({ editorFlag: true });
        await createCategoryJudge(app, ["unsolved"]);
        await app.create({
          id: "evaluator_b",
          projectId,
          name: "Rude",
          type: "evaluator",
          config: booleanConfig(),
          caller: ada,
        });

        const marked = await app.resolveForExecution({ projectId, idOrSlug: "evaluator_c" });
        const plain = await app.resolveForExecution({ projectId, idOrSlug: "evaluator_b" });

        expect(marked.verdictEngine).toEqual({
          kind: "llm_judge",
          resultType: "category",
          failOn: ["unsolved"],
        });
        expect(plain.verdictEngine).toBeNull();
      });
    });
  });
});

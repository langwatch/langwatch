/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import type { DecisionAsks } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const sourceProjectId = "project-1";
const targetProjectId = "project-2";
const ada = { type: "user", id: "user_ada" } as const;
const DECISION_MODEL = "langwatch/instant-evals";
const TONE = { id: "tone", kind: "boolean", instructions: "Is the reply polite?" } as const;
const REASONS: NonNullable<DecisionAsks["reasons"]> = {
  options: [{ name: "rude", description: "The agent was rude" }],
  askWhen: "fail",
};
const ASKING_ENGINE = {
  kind: "decision",
  resultType: "pass_fail",
  failOn: ["false"],
  questions: [TONE],
  reasons: REASONS,
};

type App = ReturnType<typeof createEvaluatorTestApp>["app"];

/** Foundations on in the projects listed, off in every other one. */
function foundationsIn(projectIds: string[]): FeatureFlagApi {
  return createApiFixture<FeatureFlagApi>({
    isEnabled: async (_flag, target) =>
      target.kind === "project" && projectIds.includes(target.projectId),
  });
}

function judgeConfig(model = DECISION_MODEL) {
  return { evaluatorType: "langevals/llm_boolean", settings: { model, prompt: "Was it right?" } };
}

function createAskingJudge(app: App) {
  return app.create({
    id: "evaluator_source",
    projectId: sourceProjectId,
    name: "Handled",
    type: "evaluator",
    config: judgeConfig(),
    caller: ada,
    failOn: ["false"],
    decisionAsks: { questions: [TONE], reasons: REASONS },
  });
}

function copyInto(app: App, newEvaluatorId = "evaluator_copy") {
  return app.copy({
    evaluatorId: "evaluator_source",
    sourceProjectId,
    projectId: targetProjectId,
    newEvaluatorId,
    actorId: "user_ada",
  });
}

async function versionEngines(
  app: App,
  { projectId, evaluatorId }: { projectId: string; evaluatorId: string },
) {
  const { versions } = await app.listVersions({ projectId, evaluatorId });
  return versions.map((row) => [row.version, row.engine]);
}

describe("Feature: The engine an evaluator judges with, on copies", () => {
  describe("given a decision model judge with failing answers, a question and reasons", () => {
    describe("when it is copied into a project that records engines", () => {
      /** @scenario A copy carries the source's engine with its failing answers, questions and reasons */
      it("records the source's engine on the copy and its first version", async () => {
        const { app } = createEvaluatorTestApp({
          flags: foundationsIn([sourceProjectId, targetProjectId]),
        });
        await createAskingJudge(app);

        const copy = await copyInto(app);

        expect(copy.engine).toEqual(ASKING_ENGINE);
        expect(
          await versionEngines(app, { projectId: targetProjectId, evaluatorId: copy.id }),
        ).toEqual([[1, ASKING_ENGINE]]);
      });
    });

    describe("when it is copied into a project that records no engine", () => {
      /** @scenario A copy into a project that records no engine keeps what only the engine holds */
      it("copies without a refusal and keeps the failing answers, questions and reasons", async () => {
        const { app } = createEvaluatorTestApp({ flags: foundationsIn([sourceProjectId]) });
        await createAskingJudge(app);

        const copy = await copyInto(app);

        expect(copy.engine).toEqual(ASKING_ENGINE);
        expect(
          await versionEngines(app, { projectId: targetProjectId, evaluatorId: copy.id }),
        ).toEqual([[1, ASKING_ENGINE]]);
      });

      /** @scenario A copy into a project that records no engine keeps what only the engine holds */
      it("records no engine when the source's engine holds nothing its config does not", async () => {
        const { app } = createEvaluatorTestApp({ flags: foundationsIn([sourceProjectId]) });
        await app.create({
          id: "evaluator_source",
          projectId: sourceProjectId,
          name: "Plain",
          type: "evaluator",
          config: judgeConfig("openai/gpt-6-luna"),
          caller: ada,
        });

        const copy = await copyInto(app);

        expect(copy.engine).toBeNull();
      });
    });
  });

  describe("given a judge and a copy of it in another project", () => {
    describe("when the source's engine changes alone and it is pushed, then cleared and synced", () => {
      /** @scenario Pushing to copies and syncing a copy carry the source's engine */
      it("carries each engine onto the copy with a version snapshotting it", async () => {
        const { app } = createEvaluatorTestApp({
          flags: foundationsIn([sourceProjectId, targetProjectId]),
        });
        await app.create({
          id: "evaluator_source",
          projectId: sourceProjectId,
          name: "Handled",
          type: "evaluator",
          config: judgeConfig(),
          caller: ada,
        });
        const copy = await copyInto(app);
        await app.update({
          id: "evaluator_source",
          projectId: sourceProjectId,
          data: {},
          caller: ada,
          failOn: ["false"],
          decisionAsks: { questions: [TONE], reasons: REASONS },
        });

        await app.pushToCopies({
          projectId: sourceProjectId,
          evaluatorId: "evaluator_source",
          actorId: "user_ada",
        });
        const pushed = await versionEngines(app, {
          projectId: targetProjectId,
          evaluatorId: copy.id,
        });
        await app.update({
          id: "evaluator_source",
          projectId: sourceProjectId,
          data: {},
          caller: ada,
          failOn: null,
          decisionAsks: null,
        });
        await app.syncFromSource({
          projectId: targetProjectId,
          evaluatorId: copy.id,
          actorId: "user_ada",
        });

        const plain = { kind: "decision", resultType: "pass_fail" };
        expect(pushed).toEqual([
          [2, ASKING_ENGINE],
          [1, plain],
        ]);
        expect(
          await versionEngines(app, { projectId: targetProjectId, evaluatorId: copy.id }),
        ).toEqual([
          [3, plain],
          [2, ASKING_ENGINE],
          [1, plain],
        ]);
      });
    });
  });

  describe("given a pass/fail judge with no failing answers marked", () => {
    describe("when a user saves it with failOn alone", () => {
      /** @scenario A save that changes only the engine appends a version */
      it("appends a version snapshotting the new failOn", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        await app.create({
          id: "evaluator_source",
          projectId: sourceProjectId,
          name: "Rude",
          type: "evaluator",
          config: judgeConfig("openai/gpt-6-luna"),
          caller: ada,
        });

        await app.update({
          id: "evaluator_source",
          projectId: sourceProjectId,
          data: {},
          caller: ada,
          failOn: ["true"],
        });

        expect(
          await versionEngines(app, {
            projectId: sourceProjectId,
            evaluatorId: "evaluator_source",
          }),
        ).toEqual([
          [2, { kind: "llm_judge", resultType: "pass_fail", failOn: ["true"] }],
          [1, { kind: "llm_judge", resultType: "pass_fail" }],
        ]);
      });
    });
  });
});

/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import {
  apiResponseEvaluatorSchema,
  evaluatorVersionListResponseSchema,
  readEvaluatorEngine,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const ada = { type: "user", id: "user_ada" } as const;
const DECISION_MODEL = "openai/decisions:gpt-6-luna";

function judgeConfig(model: string) {
  return { evaluatorType: "langevals/llm_boolean", settings: { model, prompt: "Is it polite?" } };
}

async function createJudge(app: ReturnType<typeof createEvaluatorTestApp>["app"]) {
  await app.create({
    id: "evaluator_1",
    projectId,
    name: "Polite",
    slug: "polite",
    type: "evaluator",
    config: judgeConfig("openai/gpt-6-luna"),
    caller: ada,
  });
}

describe("Feature: The engine an evaluator judges with", () => {
  describe("given a project with release_online_evaluations_foundations on", () => {
    describe("when a user creates an LLM judge and later moves it to a decision model", () => {
      /** @scenario A save records the engine on the evaluator and on the version it appends */
      it("records the engine on the evaluator and snapshots each on its version", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        await createJudge(app);
        await app.update({
          id: "evaluator_1",
          projectId,
          data: { config: judgeConfig(DECISION_MODEL) },
          caller: ada,
        });

        const evaluator = await app.getById({ id: "evaluator_1", projectId });
        expect(evaluator.engine).toEqual({ kind: "decision", resultType: "pass_fail" });
        const { versions } = await app.listVersions({ projectId, evaluatorId: "evaluator_1" });
        expect(versions.map((row) => [row.version, row.engine])).toEqual([
          [2, { kind: "decision", resultType: "pass_fail" }],
          [1, { kind: "llm_judge", resultType: "pass_fail" }],
        ]);
      });
    });

    describe("when a caller saves a type the catalogue does not hold", () => {
      /** @scenario A save of an unknown legacy type records no engine */
      it("saves the evaluator with no engine", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        const created = await app.create({
          id: "evaluator_2",
          projectId,
          name: "Retired",
          type: "evaluator",
          config: { evaluatorType: "langevals/retired_check" },
          caller: ada,
        });

        expect(created.engine ?? null).toBeNull();
      });
    });

    describe("when a caller moves a recorded LLM judge to a type the catalogue does not hold", () => {
      /** @scenario A move to an unknown legacy type clears the stored engine */
      it("clears the engine on the evaluator and the version it appends", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        await createJudge(app);
        await app.update({
          id: "evaluator_1",
          projectId,
          data: { config: { evaluatorType: "langevals/retired_check" } },
          caller: ada,
        });

        const evaluator = await app.getById({ id: "evaluator_1", projectId });
        expect(evaluator.engine ?? null).toBeNull();
        const { versions } = await app.listVersions({ projectId, evaluatorId: "evaluator_1" });
        expect(versions.map((row) => [row.version, row.engine ?? null])).toEqual([
          [2, null],
          [1, { kind: "llm_judge", resultType: "pass_fail" }],
        ]);
      });
    });
  });

  describe("given a project with only release_online_evaluations_editor on", () => {
    describe("when a user creates an LLM judge", () => {
      /** @scenario A save with only the editor flag records the engine */
      it("records the engine on the evaluator and its first version", async () => {
        const { app } = createEvaluatorTestApp({
          flags: createApiFixture<FeatureFlagApi>({
            isEnabled: async (key) => key === "release_online_evaluations_editor",
          }),
        });
        await createJudge(app);

        const evaluator = await app.getById({ id: "evaluator_1", projectId });
        expect(evaluator.engine).toEqual({ kind: "llm_judge", resultType: "pass_fail" });
        const { versions } = await app.listVersions({ projectId, evaluatorId: "evaluator_1" });
        expect(versions[0]?.engine).toEqual({ kind: "llm_judge", resultType: "pass_fail" });
      });
    });
  });

  describe("given a project with release_online_evaluations_foundations off", () => {
    describe("when a user creates an evaluator on langevals/exact_match", () => {
      /** @scenario A save with the flag off records no engine */
      it("records no engine, and reading still derives the specialised engine", async () => {
        const { app } = createEvaluatorTestApp({ foundations: false });
        const created = await app.create({
          id: "evaluator_3",
          projectId,
          name: "Exact",
          type: "evaluator",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
          caller: ada,
        });

        expect(created.engine ?? null).toBeNull();
        const { versions } = await app.listVersions({ projectId, evaluatorId: "evaluator_3" });
        expect(versions[0]?.engine ?? null).toBeNull();
        expect(readEvaluatorEngine({ ...created, isDecisionModel: isDecisionModelId })).toEqual({
          kind: "engine",
          engine: { kind: "specialised", evaluatorType: "langevals/exact_match" },
        });
      });
    });
  });

  describe("given a project whose flag read fails", () => {
    describe("when a user creates an evaluator", () => {
      /** @scenario A flag that cannot be read records no engine and the save goes through */
      it("saves the evaluator with no engine", async () => {
        const flags = createApiFixture<FeatureFlagApi>({
          isEnabled: async () => {
            throw new Error("flag store down");
          },
        });
        const { app } = createEvaluatorTestApp({ flags });
        await createJudge(app);

        const evaluator = await app.getById({ id: "evaluator_1", projectId });
        expect(evaluator.engine ?? null).toBeNull();
      });
    });
  });

  describe("given an archived evaluator whose row records the specialised engine", () => {
    describe("when a monitor that follows it is read to run an evaluation", () => {
      /** @scenario An archived evaluator reads its engine from its stored row and runs no version */
      it("reads with no version and the engine of its stored row", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        const created = await app.create({
          id: "evaluator_4",
          projectId,
          name: "Exact",
          type: "evaluator",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
          caller: ada,
        });

        const evaluator = await app.atLabelOrLatest({
          evaluator: { ...created, archivedAt: new Date() },
          label: "production",
        });

        expect(evaluator.version).toBeNull();
        expect(evaluator.engine).toEqual({
          kind: "specialised",
          evaluatorType: "langevals/exact_match",
        });
      });
    });
  });

  describe("given an evaluator that records an engine", () => {
    describe("when it is read through the REST API or its versions are listed there", () => {
      /** @scenario REST and the version list publish no engine */
      it("carries the same fields as before engines existed", async () => {
        const { app } = createEvaluatorTestApp({ foundations: true });
        await createJudge(app);

        const evaluator = await app.findByIdOrSlugWithFields({ idOrSlug: "polite", projectId });
        expect(evaluator?.engine).toBeDefined();
        expect(apiResponseEvaluatorSchema.parse(evaluator)).not.toHaveProperty("engine");
        const listed = await app.listVersions({ projectId, evaluatorId: "evaluator_1" });
        const wire = evaluatorVersionListResponseSchema.parse({
          data: listed.versions,
          labels: [],
        });
        expect(wire.data[0]).not.toHaveProperty("engine");
        expect(wire.data[0]).toHaveProperty("config");
      });
    });
  });
});

/**
 * The engine move as the app wires it: language detection has nothing to move.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

describe("EvaluatorModule.moveToEngines", () => {
  describe("when the project has a language detection evaluator", () => {
    /** @scenario "Language detection needs no move" */
    it.each([
      [{ evaluatorType: "lingua/language_detection" }],
      [
        {
          evaluatorType: "lingua/language_detection",
          settings: { check_for: "output_matches_language", expected_language: "FR" },
        },
      ],
    ])("does not report %j and writes nothing", async (config) => {
      const { app, repository } = createEvaluatorTestApp();
      await repository.create({
        id: "lang",
        projectId: "project-1",
        name: "Language",
        type: "evaluator",
        config,
      });

      const report = await app.moveToEngines({ projectId: "project-1", dryRun: false });

      expect(report.items).toEqual([]);
      const versions = await repository.findVersions({
        projectId: "project-1",
        evaluatorId: "lang",
      });
      expect(versions.map(({ version, config: stored }) => [version, stored])).toEqual([
        [1, config],
      ]);
    });
  });
});

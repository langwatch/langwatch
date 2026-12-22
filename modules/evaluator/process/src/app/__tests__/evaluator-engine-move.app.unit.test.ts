/**
 * The engine move as the app wires it: the oldest supported release is the release baseline the
 * image ships, so a self-hosted install moves language detection only once that baseline reads
 * `langwatch/instant-preview`.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { loadReleaseBaseline } from "@langwatch/upgrade/manifest";
import { describe, expect, it } from "vitest";

import {
  compareReleases,
  LINGUA_MOVED_MODEL_FIRST_READER_RELEASE,
  linguaMoveAllowedOf,
} from "../../rules/evaluator-engine-move.rules.ts";
import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

describe("EvaluatorModule.moveToEngines", () => {
  describe("when self-hosted on the release baseline this image ships", () => {
    /** @scenario "Self-hosted keeps language detection while a supported release cannot read the moved model id" */
    it("moves language detection only when the baseline reads the moved model id", async () => {
      const baseline = loadReleaseBaseline().release;
      const readable = compareReleases(baseline, LINGUA_MOVED_MODEL_FIRST_READER_RELEASE) >= 0;
      const { app, repository } = createEvaluatorTestApp({
        modelProviders: {
          listDecisionModelsForProject: async () => [],
        },
      });
      await repository.create({
        id: "lang",
        projectId: "project-1",
        name: "Language",
        type: "evaluator",
        config: { evaluatorType: "lingua/language_detection" },
      });

      const report = await app.moveToEngines({ projectId: "project-1", dryRun: true });

      expect(report.items[0]?.reason).toBe(
        readable ? "no_decision_model" : "previous_release_cannot_read",
      );
    });
  });

  describe("when the oldest supported release is compared with the first reader", () => {
    /** @scenario "Self-hosted keeps language detection while a supported release cannot read the moved model id" */
    it.each([
      ["3.18.1", false, false],
      ["3.21.0", false, false],
      ["3.28.0", false, false],
      ["3.29.0", false, true],
      ["3.30.1", false, true],
      ["3.18.1", true, true],
    ] as const)("release %s, hosted %s: moves %s", (oldestSupportedRelease, isSaas, allowed) => {
      expect(linguaMoveAllowedOf({ isSaas, oldestSupportedRelease })).toBe(allowed);
    });
  });
});

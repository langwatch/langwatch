/**
 * The engine move as the app wires it: a self-hosted install moves language detection only when
 * the release it would roll back to reads `langwatch/instant-preview`. With no ledger record, that
 * release is the baseline the image ships.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { loadReleaseBaseline } from "@langwatch/upgrade/manifest";
import { describe, expect, it } from "vitest";

import { MemoryUpgradeHistoryRepository } from "../../repositories/memory/memory.upgrade-history.repository.ts";
import {
  compareReleases,
  LINGUA_MOVED_MODEL_FIRST_READER_RELEASE,
  linguaMoveAllowedOf,
  rollbackReleaseOf,
} from "../../rules/evaluator-engine-move.rules.ts";
import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

async function moveLanguageDetection(upgradeHistory: MemoryUpgradeHistoryRepository) {
  const { app, repository } = createEvaluatorTestApp({
    upgradeHistory,
    modelProviders: {
      listDecisionModelsForProject: async () => [{}] as never,
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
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
  return report.items[0];
}

describe("EvaluatorModule.moveToEngines", () => {
  describe("when self-hosted with no upgrade run in the ledger", () => {
    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it("falls back to the release baseline this image ships", async () => {
      const baseline = loadReleaseBaseline().release;
      const readable = compareReleases(baseline, LINGUA_MOVED_MODEL_FIRST_READER_RELEASE) >= 0;

      const item = await moveLanguageDetection(MemoryUpgradeHistoryRepository.create());

      expect(item?.outcome).toBe(readable ? "moved" : "left");
      expect(item?.reason).toBe(readable ? null : "previous_release_cannot_read");
    });
  });

  describe("when self-hosted and the ledger names the release it upgraded from", () => {
    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it("moves language detection from 3.29.0 on", async () => {
      const item = await moveLanguageDetection(
        MemoryUpgradeHistoryRepository.create({ releases: ["3.37.0", "3.29.0"] }),
      );

      expect(item?.outcome).toBe("moved");
    });
  });

  describe("when the ledger's releases name the rollback target", () => {
    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it.each([
      [["3.37.0", "3.28.0"], "3.28.0"],
      [["3.37.0", "3.30.0", "3.22.0"], "3.30.0"],
      [["3.30.0", "3.37.0", "3.22.0"], "3.22.0"],
    ] as const)("releases %j roll back to %s", (releases, release) => {
      expect(rollbackReleaseOf(releases)).toEqual({ kind: "recorded", release });
    });

    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it("names no release when the ledger has no run", () => {
      expect(rollbackReleaseOf([])).toEqual({ kind: "no_runs" });
    });

    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it("never names the release being installed", () => {
      expect(rollbackReleaseOf(["3.37.0"])).toEqual({ kind: "no_runs" });
      expect(rollbackReleaseOf(["3.37.0", "3.37.0"])).toEqual({ kind: "no_runs" });
    });
  });

  describe("when the rollback release is compared with the first reader", () => {
    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it.each([
      ["3.18.1", false, false],
      ["3.21.0", false, false],
      ["3.28.0", false, false],
      ["3.29.0", false, true],
      ["3.30.1", false, true],
      ["3.18.1", true, true],
    ] as const)("release %s, hosted %s: moves %s", (rollbackRelease, isSaas, allowed) => {
      expect(linguaMoveAllowedOf({ isSaas, rollbackRelease })).toBe(allowed);
    });
  });
});

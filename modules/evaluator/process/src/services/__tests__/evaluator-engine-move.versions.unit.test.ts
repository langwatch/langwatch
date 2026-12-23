/**
 * The move of langevals evaluators onto LangWatch engines:
 * labels, second runs and writes that find the evaluator changed.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { projectId, setup, judge } from "./evaluator-engine-move.fixture.ts";

describe("EvaluatorEngineMoveService", () => {
  describe("when labels point at versions", () => {
    /** @scenario "Labels on the latest version follow the moved version" */
    it("moves labels on the latest version and leaves the others", async () => {
      const { repository, service, create } = setup();
      await create({ id: "judge", config: judge("langevals/llm_boolean") });
      await repository.update({
        id: "judge",
        projectId,
        data: { config: judge("langevals/llm_boolean", "openai/gpt-6-sol") },
      });
      const [v2, v1] = await repository.findVersions({ projectId, evaluatorId: "judge" });
      const label = (name: string, versionId: string) =>
        repository.assignLabel({
          projectId,
          evaluatorId: "judge",
          label: name,
          versionId,
          actorId: "u",
        });
      await label("production", v2!.id);
      await label("staging", v1!.id);

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        before: { version: 2 },
        after: { version: 3 },
        labelsMoved: ["production"],
        labelsLeft: [{ label: "staging", version: 1 }],
      });
      const labels = await repository.findLabels({ projectId, ids: ["judge"] });
      expect(labels.map((row) => [row.label, row.version])).toEqual([
        ["production", 3],
        ["staging", 1],
      ]);
    });
  });

  describe("when a label is removed while the move is written", () => {
    /** @scenario "Labels on the latest version follow the moved version" */
    it("names the label as moved only if it was still there to move", async () => {
      const { repository, service, create } = setup();
      await create({ id: "judge", config: judge("langevals/llm_boolean") });
      const [v1] = await repository.findVersions({ projectId, evaluatorId: "judge" });
      const label = { projectId, evaluatorId: "judge", label: "production" };
      await repository.assignLabel({ ...label, versionId: v1!.id, actorId: "u" });
      const findLabels = repository.findLabels.bind(repository);
      let versionWhenRemoved: number | undefined;
      repository.findLabels = async (input) => {
        const rows = await findLabels(input);
        versionWhenRemoved ??= rows[0]?.version;
        await repository.removeLabel(label);
        return rows;
      };

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]?.labelsMoved).toEqual(versionWhenRemoved === 2 ? ["production"] : []);
    });
  });

  describe("when the move runs twice", () => {
    /** @scenario "A second move changes nothing" */
    it("reports already moved and writes no version the second time", async () => {
      const { repository, service, create } = setup();
      await create({ id: "judge", config: judge("langevals/llm_boolean") });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });

      await service.moveToEngines({ projectId, dryRun: false });
      const second = await service.moveToEngines({ projectId, dryRun: false });

      expect(
        second.items.map((item) => [item.evaluatorId, item.outcome, item.after?.version]),
      ).toEqual([
        ["judge", "already_moved", 2],
        ["pii", "already_moved", 2],
      ]);
      for (const id of ["judge", "pii"]) {
        expect(await repository.findVersions({ projectId, evaluatorId: id })).toHaveLength(2);
      }
    });

    /** @scenario "A second move changes nothing" */
    it("reports the current type, engine and version on an already moved evaluator", async () => {
      const { service, create } = setup();
      await create({
        id: "dec",
        config: judge("langevals/llm_boolean", "langwatch/instant-preview"),
      });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });

      await service.moveToEngines({ projectId, dryRun: false });
      const second = await service.moveToEngines({ projectId, dryRun: false });

      expect(second.items.map(({ evaluatorId, after }) => [evaluatorId, after])).toEqual([
        ["dec", { evaluatorType: "langevals/llm_boolean", engineKind: "decision", version: 2 }],
        ["pii", { evaluatorType: "presidio/pii_detection", engineKind: "specialised", version: 2 }],
      ]);
    });

    /** @scenario "A second move changes nothing" */
    it("moves an evaluator written before versions existed once, backfilling its first version", async () => {
      const { repository, service } = setup();
      const now = new Date();
      repository.seedUnversioned({
        id: "old",
        projectId,
        name: "Old",
        slug: "old",
        type: "evaluator",
        config: judge("langevals/llm_boolean"),
        engine: null,
        workflowId: null,
        workflowVersionId: null,
        copiedFromEvaluatorId: null,
        templateId: null,
        templateVersion: null,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        createdById: null,
        updatedById: null,
      });

      const first = await service.moveToEngines({ projectId, dryRun: false });
      const second = await service.moveToEngines({ projectId, dryRun: false });

      expect(first.items[0]).toMatchObject({
        outcome: "moved",
        before: { version: null },
        after: { version: 2 },
      });
      expect(second.items[0]).toMatchObject({ outcome: "already_moved" });
      const versions = await repository.findVersions({ projectId, evaluatorId: "old" });
      expect(versions.map((row) => [row.version, row.engine?.kind ?? null])).toEqual([
        [2, "llm_judge"],
        [1, null],
      ]);
    });
  });

  describe("when the evaluator changed after the move read it", () => {
    /** @scenario "A write that finds the evaluator changed reads it again" */
    it("refuses the stale write and moves the evaluator as it now is", async () => {
      const { repository, service, create } = setup();
      const created = await create({ id: "judge", config: judge("langevals/llm_boolean") });
      const stale = await repository.appendEngineMove({
        id: "judge",
        projectId,
        readUpdatedAt: fromDate(new Date(created.updatedAt.getTime() - 1)),
        readLatestVersion: null,
        read: { config: created.config, engine: created.engine },
        config: judge("langevals/llm_boolean"),
        engine: { kind: "llm_judge", resultType: "pass_fail" },
        commitMessage: "x",
      });
      expect(stale).toEqual({ kind: "stale" });
      await repository.update({
        id: "judge",
        projectId,
        data: { config: judge("langevals/llm_score") },
      });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        after: { evaluatorType: "langevals/llm_score", engineKind: "llm_judge", version: 3 },
      });
    });

    /** @scenario "A write that finds the evaluator changed reads it again" */
    it("refuses a write when the evaluator is archived while the write runs", async () => {
      const { repository, create } = setup();
      const created = await create({ id: "judge", config: judge("langevals/llm_boolean") });

      const read = await repository.findVersion({ projectId, evaluatorId: "judge" });

      const moving = repository.appendEngineMove({
        id: "judge",
        projectId,
        readUpdatedAt: fromDate(created.updatedAt),
        readLatestVersion: read?.version ?? null,
        read: { config: created.config, engine: created.engine },
        config: judge("langevals/llm_boolean"),
        engine: { kind: "llm_judge", resultType: "pass_fail" },
        commitMessage: "x",
      });
      await repository.archive({ id: "judge", projectId });

      expect(await moving).toEqual({ kind: "stale" });
      expect(await repository.findById({ id: "judge", projectId })).toBeUndefined();
    });

    /** @scenario "A write that finds the evaluator changed reads it again" */
    it("lets only the first of two moves prepared from the same read write", async () => {
      const { repository, create } = setup();
      const created = await create({ id: "judge", config: judge("langevals/llm_boolean") });
      const read = await repository.findVersion({ projectId, evaluatorId: "judge" });
      const prepared = {
        id: "judge",
        projectId,
        readUpdatedAt: fromDate(created.updatedAt),
        readLatestVersion: read?.version ?? null,
        read: { config: created.config, engine: created.engine },
        config: judge("langevals/llm_boolean"),
        engine: { kind: "llm_judge", resultType: "pass_fail" } as const,
        commitMessage: "Moved to LangWatch's LLM judge by the upgrade",
      };

      const first = await repository.appendEngineMove(prepared);
      const second = await repository.appendEngineMove(prepared);

      expect(first).toMatchObject({ kind: "written" });
      expect(second).toEqual({ kind: "stale" });
      const versions = await repository.findVersions({ projectId, evaluatorId: "judge" });
      const moves = versions.filter((version) => version.commitMessage === prepared.commitMessage);
      expect(moves).toHaveLength(1);
    });

    /** @scenario "A write that finds the evaluator changed reads it again" */
    it("refuses a move that read the row before another pass moved it and the version after", async () => {
      const { repository, service, create } = setup();
      const created = await create({ id: "judge", config: judge("langevals/llm_boolean") });
      await service.moveToEngines({ projectId, dryRun: false });
      const latest = await repository.findVersion({ projectId, evaluatorId: "judge" });

      const mixed = await repository.appendEngineMove({
        id: "judge",
        projectId,
        readUpdatedAt: fromDate(created.updatedAt),
        readLatestVersion: latest?.version ?? null,
        read: { config: created.config, engine: created.engine },
        config: judge("langevals/llm_boolean"),
        engine: { kind: "llm_judge", resultType: "pass_fail" },
        commitMessage: "mixed",
      });

      expect(mixed).toEqual({ kind: "stale" });
      const versions = await repository.findVersions({ projectId, evaluatorId: "judge" });
      expect(versions.filter((version) => version.commitMessage === "mixed")).toEqual([]);
    });
  });
});

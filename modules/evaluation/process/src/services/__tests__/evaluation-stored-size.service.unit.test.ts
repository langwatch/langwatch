/**
 * @see modules/evaluation/specs/evaluation-stored-size.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryEvaluationStoredSizeRepository } from "../../repositories/memory/memory.evaluation-stored-size.repository.ts";
import {
  EvaluationStoredSizeService,
  type StoredSizeProgress,
} from "../evaluation-stored-size.service.ts";

function harness({ privateOrganizations = [] }: { privateOrganizations?: string[] } = {}) {
  const sizes = MemoryEvaluationStoredSizeRepository.create();
  sizes.privateOrganizations = privateOrganizations;
  const saved: StoredSizeProgress[] = [];
  const service = EvaluationStoredSizeService.create({ sizes, pollIntervalMs: 0 });
  const run = ({ dryRun = false }: { dryRun?: boolean } = {}) =>
    service.storeEvaluationRunSizes({
      dryRun,
      signal: new AbortController().signal,
      onTargetDone: async (progress) => void saved.push({ ...progress, done: [...progress.done] }),
    });
  return { sizes, saved, run };
}

describe("EvaluationStoredSizeService", () => {
  describe("given parts without stored sizes on the shared target and a private dataplane", () => {
    let { sizes, saved, run } = harness();
    beforeEach(() => {
      ({ sizes, saved, run } = harness({ privateOrganizations: ["org-private"] }));
      sizes.setPartsWithoutStoredSizes({ parts: 3 });
      sizes.setPartsWithoutStoredSizes({ organizationId: "org-private", parts: 2 });
    });

    /** @scenario "The step starts one materialisation per ClickHouse target and waits for it" */
    it("starts one materialisation on each target and saves after each", async () => {
      const report = await run();

      expect(report.done).toEqual(["shared", "org-private"]);
      expect(saved.map((progress) => progress.done)).toEqual([
        ["shared"],
        ["shared", "org-private"],
      ]);
      expect(await sizes.findSizeMaterialisations({})).toHaveLength(1);
      expect(await sizes.findSizeMaterialisations({ organizationId: "org-private" })).toHaveLength(
        1,
      );
      expect(await sizes.countPartsWithoutStoredSizes({})).toBe(0);
    });

    /** @scenario "One failing target does not stop the others" */
    it("stores the shared target and fails naming the private dataplane", async () => {
      sizes.recordMaterialisation({
        organizationId: "org-private",
        materialisation: {
          mutationId: "mutation_3.txt",
          isDone: false,
          partsToDo: 2,
          latestFailReason: "Memory limit exceeded",
        },
      });

      await expect(run()).rejects.toThrow(/org-private.*mutation_3\.txt/);

      expect(saved.map((progress) => progress.done)).toEqual([["shared"]]);
      expect(await sizes.countPartsWithoutStoredSizes({})).toBe(0);
    });
  });

  describe("given a target an earlier run saved as done", () => {
    /** @scenario "Every target is checked again on each run" */
    it("starts a materialisation once it has parts without stored sizes again", async () => {
      const { sizes, run } = harness();
      await run();
      sizes.setPartsWithoutStoredSizes({ parts: 2 });

      const report = await run();

      expect(report.done).toEqual(["shared"]);
      expect(await sizes.findSizeMaterialisations({})).toHaveLength(1);
      expect(await sizes.countPartsWithoutStoredSizes({})).toBe(0);
    });
  });

  describe("given every part already stores its size", () => {
    /** @scenario "A target that already stores every size is left alone" */
    it("starts nothing, on the first run or the second", async () => {
      const { sizes, run } = harness();

      const first = await run();
      const second = await run();

      expect(first.done).toEqual(["shared"]);
      expect(second.done).toEqual(["shared"]);
      expect(await sizes.findSizeMaterialisations({})).toEqual([]);
    });
  });

  describe("when the step runs as a dry run", () => {
    /** @scenario "A dry run lists the targets it would materialise and starts nothing" */
    it("lists the target under wouldStart and starts nothing", async () => {
      const { sizes, saved, run } = harness();
      sizes.setPartsWithoutStoredSizes({ parts: 4 });

      const report = await run({ dryRun: true });

      expect(report).toEqual({ done: [], wouldStart: ["shared"] });
      expect(saved).toEqual([]);
      expect(await sizes.findSizeMaterialisations({})).toEqual([]);
    });
  });

  describe("given a materialisation already running", () => {
    /** @scenario "A running materialisation is waited on, not started a second time" */
    it("waits on it and starts none", async () => {
      const { sizes, run } = harness();
      sizes.setPartsWithoutStoredSizes({ parts: 4 });
      const running = {
        mutationId: "mutation_7.txt",
        isDone: false,
        partsToDo: 4,
        latestFailReason: "",
      };
      sizes.recordMaterialisation({ materialisation: running, finishesAfterReads: 2 });

      const report = await run();

      expect(report.done).toEqual(["shared"]);
      expect(await sizes.findSizeMaterialisations({})).toEqual([
        { ...running, isDone: true, partsToDo: 0 },
      ]);
    });
  });

  describe("given the materialisation ends with parts still unstored", () => {
    /** @scenario "A materialisation that ends with parts still unstored fails the step" */
    it("fails naming the target and the parts left, and saves nothing", async () => {
      const { sizes, saved, run } = harness();
      sizes.setPartsWithoutStoredSizes({ parts: 4 });
      sizes.recordMaterialisation({
        materialisation: {
          mutationId: "mutation_5.txt",
          isDone: false,
          partsToDo: 4,
          latestFailReason: "",
        },
        finishesAfterReads: 1,
        storesSizes: false,
      });

      await expect(run()).rejects.toThrow(/shared target, 4 evaluation_runs parts/);
      expect(saved).toEqual([]);
    });
  });

  describe("given ClickHouse reports the materialisation as failed", () => {
    /** @scenario "A failed materialisation fails the step with ClickHouse's reason" */
    it("fails naming the target, the mutation and the reason", async () => {
      const { sizes, run } = harness();
      sizes.setPartsWithoutStoredSizes({ parts: 4 });
      sizes.recordMaterialisation({
        materialisation: {
          mutationId: "mutation_9.txt",
          isDone: false,
          partsToDo: 4,
          latestFailReason: "Memory limit exceeded",
        },
      });

      await expect(run()).rejects.toThrow(/shared.*mutation_9\.txt.*Memory limit exceeded/);
    });
  });
});

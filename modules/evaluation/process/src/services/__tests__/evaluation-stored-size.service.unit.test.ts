/**
 * @see modules/evaluation/specs/evaluation-stored-size.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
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
  const { logger, lines } = createTestLogger();
  const service = EvaluationStoredSizeService.create({ sizes, pollIntervalMs: 0, logger });
  const run = ({
    dryRun = false,
    onSave,
  }: { dryRun?: boolean; onSave?: (progress: StoredSizeProgress) => void } = {}) =>
    service.storeEvaluationRunSizes({
      dryRun,
      signal: controller.signal,
      onProgress: async (progress) => {
        saved.push(progress);
        onSave?.(progress);
      },
    });
  const controller = new AbortController();
  return { sizes, saved, run, controller, lines };
}

const CANCELLED = "Code: 236. DB::Exception: Cancelled mutating parts. (ABORTED)";

const running = {
  mutationId: "mutation_7.txt",
  isDone: false,
  partsToDo: 4,
  latestFailReason: "",
  cancelledPartReason: "",
};

describe("EvaluationStoredSizeService", () => {
  describe("given unstored partitions on the shared target and a private dataplane", () => {
    let { sizes, saved, run } = harness();
    beforeEach(() => {
      ({ sizes, saved, run } = harness({ privateOrganizations: ["org-private"] }));
      sizes.setPartsWithoutStoredSizes({ partitionId: "202640", parts: 3 });
      sizes.setPartsWithoutStoredSizes({ partitionId: "202641", parts: 1 });
      sizes.setPartsWithoutStoredSizes({
        organizationId: "org-private",
        partitionId: "202640",
        parts: 2,
      });
    });

    /** @scenario "The step materialises one partition at a time and saves after each" */
    it("starts one materialisation per partition and saves after each", async () => {
      const report = await run();

      expect(sizes.started).toEqual(["shared/202640", "shared/202641", "org-private/202640"]);
      expect(report).toEqual({
        done: ["shared", "org-private"],
        partitionsStored: 3,
        wouldStart: [],
      });
      expect(saved.map(({ done, partitionsStored }) => [done, partitionsStored])).toEqual([
        [[], 1],
        [[], 2],
        [["shared"], 2],
        [["shared"], 3],
        [["shared", "org-private"], 3],
      ]);
      expect(await sizes.findUnstoredPartitions({})).toEqual([]);
    });

    /** @scenario "An aborted run starts no further partition" */
    it("stops after the partition in hand when the run is aborted", async () => {
      const { sizes, saved, run, controller } = harness({ privateOrganizations: ["org-private"] });
      sizes.setPartsWithoutStoredSizes({ partitionId: "202640", parts: 3 });
      sizes.setPartsWithoutStoredSizes({ partitionId: "202641", parts: 1 });

      const report = await run({ onSave: () => controller.abort() });

      expect(sizes.started).toEqual(["shared/202640"]);
      expect(report.partitionsStored).toBe(1);
      expect(saved).toHaveLength(1);
    });

    /** @scenario "One failing target does not stop the others" */
    it("stores the shared target and fails naming the private dataplane", async () => {
      sizes.recordMaterialisation({
        organizationId: "org-private",
        partitionId: "202640",
        materialisation: { ...running, latestFailReason: "Memory limit exceeded" },
      });

      await expect(run()).rejects.toThrow(/^\[org-private\] .*202640.*mutation_7\.txt/);

      expect(saved.at(-1)?.done).toEqual(["shared"]);
      expect(await sizes.findUnstoredPartitions({})).toEqual([]);
    });

    /** @scenario "A dry run reports what it would rewrite and starts nothing" */
    it("reports partitions, parts and bytes per target and starts nothing", async () => {
      const report = await run({ dryRun: true });

      expect(report.wouldStart).toEqual([
        {
          target: "shared",
          partitions: 2,
          parts: 4,
          unstoredParts: 4,
          bytesOnDisk: 4096,
          compactBytesOnDisk: 0,
        },
        {
          target: "org-private",
          partitions: 1,
          parts: 2,
          unstoredParts: 2,
          bytesOnDisk: 2048,
          compactBytesOnDisk: 0,
        },
      ]);
      expect(report.done).toEqual([]);
      expect(saved).toEqual([]);
      expect(sizes.started).toEqual([]);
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
      expect(sizes.started).toEqual([]);
    });
  });

  describe("given a target an earlier run saved as done", () => {
    /** @scenario "Every target is checked again on each run" */
    it("starts a materialisation once it has parts without stored sizes again", async () => {
      const { sizes, run } = harness();
      await run();
      sizes.setPartsWithoutStoredSizes({ partitionId: "202650", parts: 2 });

      const report = await run();

      expect(report.done).toEqual(["shared"]);
      expect(sizes.started).toEqual(["shared/202650"]);
    });
  });

  describe("given a materialisation already running in a partition", () => {
    /** @scenario "A running materialisation is waited on, not started a second time" */
    it("waits on it and starts none there", async () => {
      const { sizes, run } = harness();
      sizes.setPartsWithoutStoredSizes({ partitionId: "202640", parts: 4 });
      sizes.recordMaterialisation({
        partitionId: "202640",
        materialisation: running,
        finishesAfterReads: 2,
      });

      const report = await run();

      expect(report.done).toEqual(["shared"]);
      expect(sizes.started).toEqual([]);
      expect(await sizes.findSizeMaterialisations({ partitionId: "202640" })).toEqual([
        { ...running, isDone: true, partsToDo: 0 },
      ]);
    });
  });

  describe("given ClickHouse lists a part of the materialisation it cancelled", () => {
    /** @scenario "A materialisation held up by a cancelled part is waited for and logged once" */
    it("warns once per target with the text and goes on waiting until it is done", async () => {
      const { sizes, run, lines } = harness({ privateOrganizations: ["org-private"] });
      for (const target of [{}, { organizationId: "org-private" }]) {
        sizes.setPartsWithoutStoredSizes({ ...target, partitionId: "202640", parts: 4 });
        sizes.recordMaterialisation({
          ...target,
          partitionId: "202640",
          materialisation: { ...running, cancelledPartReason: CANCELLED },
          finishesAfterReads: 4,
        });
      }

      const report = await run();

      expect(report.done).toEqual(["shared", "org-private"]);
      const warning = {
        level: 40,
        table: "evaluation_runs",
        partitionId: "202640",
        mutationId: "mutation_7.txt",
        partsToDo: 4,
        reason: CANCELLED,
      };
      expect([...lines]).toEqual([
        expect.objectContaining({ ...warning, target: "shared" }),
        expect.objectContaining({ ...warning, target: "org-private" }),
      ]);
    });
  });

  describe("given the materialisation ends with parts still unstored", () => {
    /** @scenario "A materialisation that ends with parts still unstored fails the step" */
    it("fails naming the target, the partition and the parts left, and saves nothing", async () => {
      const { sizes, saved, run } = harness();
      sizes.setPartsWithoutStoredSizes({ partitionId: "202640", parts: 4 });
      sizes.recordMaterialisation({
        partitionId: "202640",
        materialisation: running,
        finishesAfterReads: 1,
        storesSizes: false,
      });

      await expect(run()).rejects.toThrow(/shared target, partition 202640 still has 4/);
      expect(saved).toEqual([]);
    });
  });

  describe("given ClickHouse reports the materialisation as failed", () => {
    /** @scenario "A failed materialisation fails the step with ClickHouse's reason" */
    it("fails naming the target, the partition, the mutation and the reason", async () => {
      const { sizes, run } = harness();
      sizes.setPartsWithoutStoredSizes({ partitionId: "202640", parts: 4 });
      sizes.recordMaterialisation({
        partitionId: "202640",
        materialisation: {
          mutationId: "mutation_9.txt",
          isDone: false,
          partsToDo: 4,
          latestFailReason: "Memory limit exceeded",
          cancelledPartReason: "",
        },
      });

      await expect(run()).rejects.toThrow(
        /shared target, partition 202640 .*mutation_9\.txt.*Memory limit exceeded/,
      );
    });
  });
});

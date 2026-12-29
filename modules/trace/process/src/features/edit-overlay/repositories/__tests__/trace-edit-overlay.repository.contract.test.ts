import type { TraceEditOverlayPatch } from "@langwatch/trace-contract";
/**
 * @vitest-environment node
 * The reviewer-correction contract, run against every backend the package
 * can reach: the memory twin always runs; Postgres joins per vitest config.
 */
import { describe, expect, it } from "vitest";

import { MemoryTraceEditOverlayRepository } from "../../../../repositories/memory/memory.trace-edit-overlay.repository.ts";
import type { TraceEditOverlayRepository } from "../trace-edit-overlay.repository.ts";

const backends: readonly { name: string; create: () => TraceEditOverlayRepository }[] = [
  { name: "memory", create: () => MemoryTraceEditOverlayRepository.create() },
];

const patch: TraceEditOverlayPatch = {
  version: 1,
  spans: [{ spanId: "span-1", name: "cleaned up" }],
  deletedSpanIds: [],
};

describe.each(backends)("given the $name trace edit overlay repository", ({ create }) => {
  describe("when nobody has corrected the trace", () => {
    /** @scenario "The memory and Postgres trace edit overlay repositories answer alike" */
    it("answers absence for a trace nobody corrected", async () => {
      const repository = create();

      await expect(
        repository.findByProjectAndTrace({ projectId: "project-1", traceId: "trace-1" }),
      ).resolves.toBeNull();
    });
  });

  describe("when a reviewer saves the first correction", () => {
    it("stores it and reads it back with attribution", async () => {
      const repository = create();

      const saved = await repository.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch,
        userId: "user-1",
      });

      expect(saved.createdById).toBe("user-1");
      expect(saved.updatedById).toBe("user-1");

      await expect(
        repository.findByProjectAndTrace({ projectId: "project-1", traceId: "trace-1" }),
      ).resolves.toMatchObject({ traceId: "trace-1", patch });
    });
  });

  describe("when a second reviewer corrects the same trace again", () => {
    it("keeps the original creator and updates the reviser", async () => {
      const repository = create();
      const created = await repository.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch,
        userId: "user-1",
      });

      const updated = await repository.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch,
        userId: "user-2",
      });

      expect(updated.id).toBe(created.id);
      expect(updated.createdById).toBe("user-1");
      expect(updated.updatedById).toBe("user-2");
    });
  });

  describe("when reading corrections for several traces at once", () => {
    it("returns only the traces that were corrected", async () => {
      const repository = create();
      await repository.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch,
        userId: "user-1",
      });

      const rows = await repository.findAllByProjectAndTraces({
        projectId: "project-1",
        traceIds: ["trace-1", "trace-uncorrected"],
      });

      expect(rows.map((row) => row.traceId)).toEqual(["trace-1"]);
    });
  });

  describe("when a correction is deleted", () => {
    it("reads back as absent", async () => {
      const repository = create();
      await repository.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch,
        userId: "user-1",
      });

      await repository.delete({ projectId: "project-1", traceId: "trace-1" });

      await expect(
        repository.findByProjectAndTrace({ projectId: "project-1", traceId: "trace-1" }),
      ).resolves.toBeNull();
    });
  });

  describe("when a write names the version that was read", () => {
    const target = { projectId: "project-1", traceId: "trace-1" };
    const other: TraceEditOverlayPatch = { ...patch, deletedSpanIds: ["span-noise"] };
    const changed = { code: "trace_edit_changed_meanwhile" };

    /** @scenario "A suggestion is stored only over the correction it was checked against" */
    it("replaces that version, and refuses once it was saved again", async () => {
      const repository = create();
      const read = await repository.upsert({ ...target, patch, userId: "user-1" });
      const write = { ...target, patch: other, userId: "user-2", updatedAt: read.updatedAt };

      expect(await repository.upsertIfUnchanged(write)).toMatchObject({ patch: other });
      await expect(repository.upsertIfUnchanged({ ...write, patch })).rejects.toMatchObject(
        changed,
      );
      expect(await repository.findByProjectAndTrace(target)).toMatchObject({ patch: other });
    });

    /** @scenario "A suggestion is stored only over the correction it was checked against" */
    it("stores a first correction only while there is none", async () => {
      const repository = create();
      const write = { ...target, userId: "user-1", updatedAt: null };

      expect(await repository.upsertIfUnchanged({ ...write, patch })).toMatchObject({ patch });
      await expect(repository.upsertIfUnchanged({ ...write, patch: other })).rejects.toMatchObject(
        changed,
      );
      expect(await repository.findByProjectAndTrace(target)).toMatchObject({ patch });
    });

    /** @scenario "A correction is deleted only as it was read" */
    it("removes that version only", async () => {
      const repository = create();
      const read = await repository.upsert({ ...target, patch, userId: "user-1" });
      const saved = await repository.upsert({ ...target, patch: other, userId: "user-2" });

      expect(await repository.deleteIfUnchanged({ ...target, updatedAt: read.updatedAt })).toBe(
        false,
      );
      expect(await repository.findByProjectAndTrace(target)).toMatchObject({ patch: other });
      expect(await repository.deleteIfUnchanged({ ...target, updatedAt: saved.updatedAt })).toBe(
        true,
      );
      expect(await repository.findByProjectAndTrace(target)).toBeNull();
    });
  });
});

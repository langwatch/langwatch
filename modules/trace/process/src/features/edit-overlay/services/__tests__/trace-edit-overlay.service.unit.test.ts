import { Temporal } from "@langwatch/time";
import type { TraceEditOverlayPatch } from "@langwatch/trace-contract";
/**
 * @vitest-environment node
 * Stored correction service: write validation, merge output-only patches,
 * degrade incompatible versions.
 */
import { describe, expect, it, vi } from "vitest";

import type { TraceEditOverlayRow } from "../../repositories/trace-edit-overlay.repository.ts";
import { TraceEditOverlayService, type TraceEditRemoval } from "../trace-edit-overlay.service.ts";

const row = (patch: unknown): TraceEditOverlayRow =>
  ({
    id: "traceedit_1",
    projectId: "project-1",
    traceId: "trace-1",
    patch,
    createdById: "user-1",
    updatedById: "user-1",
    createdAt: Temporal.Instant.from("2026-08-04T00:00:00.000Z"),
    updatedAt: Temporal.Instant.from("2026-08-04T00:00:00.000Z"),
    createdBy: { id: "user-1", name: "First Reviewer", image: null },
    updatedBy: { id: "user-1", name: "First Reviewer", image: null },
  }) as TraceEditOverlayRow;

const buildService = (stored: unknown) => {
  const upsert = vi.fn(async ({ patch }: { patch: TraceEditOverlayPatch }) => row(patch));
  const deleteRow = vi.fn(async () => undefined);
  const repository = {
    findByProjectAndTrace: vi.fn(async () => (stored ? row(stored) : null)),
    findAllByProjectAndTraces: vi.fn(async () => (stored ? [row(stored)] : [])),
    upsert,
    delete: deleteRow,
    upsertIfUnchanged: upsert,
    deleteIfUnchanged: vi.fn(async () => true),
  };

  return {
    service: TraceEditOverlayService.create(repository),
    repository,
    upsert,
    deleteRow,
  };
};

const updatedPatch = (removal: TraceEditRemoval): TraceEditOverlayPatch => {
  if (removal.outcome !== "updated") {
    throw new Error(`expected the correction to remain, got ${removal.outcome}`);
  }
  return removal.overlay.patch;
};

const removeOutput = (service: TraceEditOverlayService) =>
  service.removeTraceIOEdit({
    projectId: "project-1",
    traceId: "trace-1",
    field: "output",
    userId: "user-2",
  });

const removeInput = (service: TraceEditOverlayService) =>
  service.removeTraceIOEdit({
    projectId: "project-1",
    traceId: "trace-1",
    field: "input",
    userId: "user-2",
  });

describe("TraceEditOverlayService", () => {
  describe("given a stored correction that deletes and renames spans", () => {
    /** @scenario "Merging a suggested output preserves the rest of the correction" */
    it("keeps the deletion and the rename when an output-only correction merges in", async () => {
      const { service, upsert } = buildService({
        version: 1,
        spans: [{ spanId: "span-1", name: "cleaned up" }],
        deletedSpanIds: ["span-noise"],
      });

      const merged = await service.mergeTraceIOEdit({
        projectId: "project-1",
        traceId: "trace-1",
        field: "output",
        value: "the right answer",
        userId: "user-2",
      });

      expect(merged.patch.trace?.output).toEqual({
        value: "the right answer",
      });
      expect(merged.patch.deletedSpanIds).toEqual(["span-noise"]);
      expect(merged.patch.spans).toEqual([{ spanId: "span-1", name: "cleaned up" }]);
      expect(upsert).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a trace with no correction yet", () => {
    it("starts a correction holding only the suggested output", async () => {
      const { service } = buildService(null);

      const merged = await service.mergeTraceIOEdit({
        projectId: "project-1",
        traceId: "trace-1",
        field: "output",
        value: "the right answer",
        userId: "user-2",
      });

      expect(merged.patch).toEqual({
        version: 1,
        trace: { output: { value: "the right answer" } },
        spans: [],
        deletedSpanIds: [],
      });
    });

    describe("when the trace's own input is suggested", () => {
      /** @scenario "A suggestion on the trace's own input becomes the corrected trace input" */
      it("starts a correction holding only the corrected input", async () => {
        const { service } = buildService(null);

        const merged = await service.mergeTraceIOEdit({
          projectId: "project-1",
          traceId: "trace-1",
          field: "input",
          value: "the real question",
          userId: "user-2",
        });

        expect(merged.patch).toEqual({
          version: 1,
          trace: { input: { value: "the real question" } },
          spans: [],
          deletedSpanIds: [],
        });
      });
    });
  });

  describe("given a correction carrying both of the trace's own fields", () => {
    const bothFields = {
      version: 1,
      spans: [],
      deletedSpanIds: [],
      trace: {
        input: { value: "the real question" },
        output: { value: "the right answer" },
      },
    };

    describe("when the corrected input is taken back off", () => {
      it("keeps the corrected output", async () => {
        const { service, deleteRow } = buildService(bothFields);

        const remaining = await removeInput(service);

        expect(updatedPatch(remaining).trace).toEqual({
          output: { value: "the right answer" },
        });
        expect(deleteRow).not.toHaveBeenCalled();
      });
    });

    describe("when the corrected input is suggested again", () => {
      it("replaces it and leaves the output alone", async () => {
        const { service } = buildService(bothFields);

        const merged = await service.mergeTraceIOEdit({
          projectId: "project-1",
          traceId: "trace-1",
          field: "input",
          value: "what the user meant to ask",
          userId: "user-2",
        });

        expect(merged.patch.trace).toEqual({
          input: { value: "what the user meant to ask" },
          output: { value: "the right answer" },
        });
      });
    });
  });

  describe("given a correction whose only edit is the trace input", () => {
    describe("when the corrected input is taken back off", () => {
      it("removes the correction outright", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [],
          deletedSpanIds: [],
          trace: { input: { value: "the real question" } },
        });

        expect(await removeInput(service)).toEqual({ outcome: "cleared" });
        expect(deleteRow).toHaveBeenCalledTimes(1);
        expect(upsert).not.toHaveBeenCalled();
      });

      it("writes nothing when the correction never touched the trace input", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [],
          deletedSpanIds: [],
          trace: { output: { value: "the right answer" } },
        });

        expect(await removeInput(service)).toEqual({ outcome: "absent" });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a stored patch this build cannot interpret", () => {
    /** @scenario "A stored correction that can no longer be understood reads as none" */
    it("reads as no correction", async () => {
      const { service } = buildService({ version: 99 });

      expect(
        await service.findByTraceId({
          projectId: "project-1",
          traceId: "trace-1",
        }),
      ).toBeNull();
    });

    it("is left out of the batch read", async () => {
      const { service } = buildService({ version: 99 });

      const patches = await service.getPatchesByTraceIds({
        projectId: "project-1",
        traceIds: ["trace-1"],
      });

      expect(patches.size).toBe(0);
    });

    it("is replaced wholesale rather than merged into", async () => {
      const { service } = buildService({ version: 99 });

      const merged = await service.mergeTraceIOEdit({
        projectId: "project-1",
        traceId: "trace-1",
        field: "output",
        value: "the right answer",
        userId: "user-2",
      });

      expect(merged.patch.spans).toEqual([]);
      expect(merged.patch.trace?.output).toEqual({
        value: "the right answer",
      });
    });
  });

  describe("given a correction whose only edit is the trace output", () => {
    describe("when the corrected output is taken back off", () => {
      /** @scenario "Clearing the only suggestion returns the trace to uncorrected" */
      it("removes the correction outright", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [],
          deletedSpanIds: [],
          trace: { output: { value: "the right answer" } },
        });

        expect(await removeOutput(service)).toEqual({ outcome: "cleared" });
        expect(deleteRow).toHaveBeenCalledTimes(1);
        expect(upsert).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a correction that also carries a corrected trace input", () => {
    describe("when the corrected output is taken back off", () => {
      it("keeps the input and leaves the correction in place", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [],
          deletedSpanIds: [],
          trace: {
            input: { value: "the real question" },
            output: { value: "the right answer" },
          },
        });

        const remaining = await removeOutput(service);

        expect(updatedPatch(remaining).trace).toEqual({
          input: { value: "the real question" },
        });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledWith({
          projectId: "project-1",
          traceId: "trace-1",
          patch: {
            version: 1,
            spans: [],
            deletedSpanIds: [],
            trace: { input: { value: "the real question" } },
          },
          userId: "user-2",
        });
      });
    });
  });

  describe("given a correction that also carries a corrected metadata key", () => {
    describe("when the corrected output is taken back off", () => {
      /** @scenario "Clearing the suggestion keeps a corrected metadata key" */
      it("keeps the metadata and leaves the correction in place", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [],
          deletedSpanIds: [],
          trace: {
            metadata: { labels: ["reviewed"] },
            output: { value: "the right answer" },
          },
        });

        const remaining = await removeOutput(service);

        expect(updatedPatch(remaining).trace).toEqual({
          metadata: { labels: ["reviewed"] },
        });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledWith({
          projectId: "project-1",
          traceId: "trace-1",
          patch: {
            version: 1,
            spans: [],
            deletedSpanIds: [],
            trace: { metadata: { labels: ["reviewed"] } },
          },
          userId: "user-2",
        });
      });
    });
  });

  describe("given a correction that also renames and deletes spans", () => {
    describe("when the corrected output is taken back off", () => {
      /** @scenario "Clearing the suggestion takes the corrected output back off" */
      it("keeps the span edits and drops only the trace output", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [{ spanId: "span-1", name: "cleaned up" }],
          deletedSpanIds: ["span-noise"],
          trace: { output: { value: "the right answer" } },
        });

        const remaining = await removeOutput(service);

        expect(updatedPatch(remaining).trace).toBeUndefined();
        expect(updatedPatch(remaining).spans).toEqual([{ spanId: "span-1", name: "cleaned up" }]);
        expect(updatedPatch(remaining).deletedSpanIds).toEqual(["span-noise"]);
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledWith({
          projectId: "project-1",
          traceId: "trace-1",
          patch: {
            version: 1,
            spans: [{ spanId: "span-1", name: "cleaned up" }],
            deletedSpanIds: ["span-noise"],
          },
          userId: "user-2",
        });
      });
    });
  });

  describe("given a trace with nothing to take off", () => {
    describe("when the corrected output is taken back off", () => {
      it("writes nothing when the trace has no correction", async () => {
        const { service, deleteRow, upsert } = buildService(null);

        expect(await removeOutput(service)).toEqual({ outcome: "absent" });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
      });

      it("writes nothing when the correction never touched the trace output", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [{ spanId: "span-1", name: "cleaned up" }],
          deletedSpanIds: [],
        });

        expect(await removeOutput(service)).toEqual({ outcome: "absent" });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a stored correction that renames one span and deletes another", () => {
    const storedEdits = {
      version: 1,
      spans: [{ spanId: "span-1", name: "cleaned up" }],
      deletedSpanIds: ["span-noise"],
    };

    /** @scenario "A suggestion on one field leaves the rest of the correction alone" */
    it("keeps the rename and the deletion when a third span's output merges in", async () => {
      const { service, upsert } = buildService(storedEdits);

      const merged = await service.mergeSpanFieldEdit({
        projectId: "project-1",
        traceId: "trace-1",
        spanId: "span-2",
        field: "output",
        text: "the right answer",
        userId: "user-2",
      });

      expect(merged.patch.spans).toEqual([
        { spanId: "span-1", name: "cleaned up" },
        {
          spanId: "span-2",
          output: { type: "text", value: "the right answer" },
        },
      ]);
      expect(merged.patch.deletedSpanIds).toEqual(["span-noise"]);
      expect(merged.patch.trace).toBeUndefined();
      expect(upsert).toHaveBeenCalledTimes(1);
    });

    it("leaves the rename in place when the renamed span's output is corrected", async () => {
      const { service } = buildService(storedEdits);

      const merged = await service.mergeSpanFieldEdit({
        projectId: "project-1",
        traceId: "trace-1",
        spanId: "span-1",
        field: "output",
        text: "the right answer",
        userId: "user-2",
      });

      expect(merged.patch.spans).toEqual([
        {
          spanId: "span-1",
          name: "cleaned up",
          output: { type: "text", value: "the right answer" },
        },
      ]);
    });
  });

  describe("given a trace with no correction yet", () => {
    describe("when a span's output is suggested", () => {
      it("starts a correction holding only that field", async () => {
        const { service } = buildService(null);

        const merged = await service.mergeSpanFieldEdit({
          projectId: "project-1",
          traceId: "trace-1",
          spanId: "span-1",
          field: "output",
          text: "the right answer",
          userId: "user-2",
        });

        expect(merged.patch).toEqual({
          version: 1,
          spans: [
            {
              spanId: "span-1",
              output: { type: "text", value: "the right answer" },
            },
          ],
          deletedSpanIds: [],
        });
      });

      it("reads a suggested transcript back as a transcript", async () => {
        const { service } = buildService(null);

        const merged = await service.mergeSpanFieldEdit({
          projectId: "project-1",
          traceId: "trace-1",
          spanId: "span-1",
          field: "input",
          text: '[{"role":"user","content":"what is the capital?"}]',
          userId: "user-2",
        });

        expect(merged.patch.spans[0]?.input).toEqual({
          type: "chat_messages",
          value: [{ role: "user", content: "what is the capital?" }],
        });
      });
    });
  });

  describe("given a correction holding a suggested span output", () => {
    const storedSuggestion = {
      version: 1,
      spans: [
        {
          spanId: "span-1",
          name: "cleaned up",
          output: { type: "text", value: "the right answer" },
        },
      ],
      deletedSpanIds: [],
    };

    describe("when the suggested field is taken back off", () => {
      it("keeps the span's other edits", async () => {
        const { service, deleteRow } = buildService(storedSuggestion);

        const remaining = await service.removeSpanFieldEdit({
          projectId: "project-1",
          traceId: "trace-1",
          spanId: "span-1",
          field: "output",
          userId: "user-2",
        });

        expect(updatedPatch(remaining).spans).toEqual([{ spanId: "span-1", name: "cleaned up" }]);
        expect(deleteRow).not.toHaveBeenCalled();
      });

      it("drops the span when the field was all it corrected", async () => {
        const { service } = buildService({
          version: 1,
          spans: [
            {
              spanId: "span-1",
              output: { type: "text", value: "the right answer" },
            },
            { spanId: "span-2", name: "cleaned up" },
          ],
          deletedSpanIds: [],
        });

        const remaining = await service.removeSpanFieldEdit({
          projectId: "project-1",
          traceId: "trace-1",
          spanId: "span-1",
          field: "output",
          userId: "user-2",
        });

        expect(updatedPatch(remaining).spans).toEqual([{ spanId: "span-2", name: "cleaned up" }]);
      });

      it("returns the trace to uncorrected when the field was the whole correction", async () => {
        const { service, deleteRow, upsert } = buildService({
          version: 1,
          spans: [
            {
              spanId: "span-1",
              output: { type: "text", value: "the right answer" },
            },
          ],
          deletedSpanIds: [],
        });

        expect(
          await service.removeSpanFieldEdit({
            projectId: "project-1",
            traceId: "trace-1",
            spanId: "span-1",
            field: "output",
            userId: "user-2",
          }),
        ).toEqual({ outcome: "cleared" });
        expect(deleteRow).toHaveBeenCalledTimes(1);
        expect(upsert).not.toHaveBeenCalled();
      });

      it("leaves the corrected trace output alone", async () => {
        const { service } = buildService({
          version: 1,
          trace: { output: { value: "corrected in the drawer" } },
          spans: [
            {
              spanId: "span-1",
              output: { type: "text", value: "the right answer" },
            },
          ],
          deletedSpanIds: [],
        });

        const remaining = await service.removeSpanFieldEdit({
          projectId: "project-1",
          traceId: "trace-1",
          spanId: "span-1",
          field: "output",
          userId: "user-2",
        });

        expect(updatedPatch(remaining).trace).toEqual({
          output: { value: "corrected in the drawer" },
        });
        expect(updatedPatch(remaining).spans).toEqual([]);
      });
    });

    describe("when a field the correction never held is taken back off", () => {
      it("writes nothing", async () => {
        const { service, deleteRow, upsert } = buildService(storedSuggestion);

        expect(
          await service.removeSpanFieldEdit({
            projectId: "project-1",
            traceId: "trace-1",
            spanId: "span-1",
            field: "input",
            userId: "user-2",
          }),
        ).toEqual({ outcome: "absent" });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
      });

      it("writes nothing for a span the correction never touched", async () => {
        const { service, deleteRow, upsert } = buildService(storedSuggestion);

        expect(
          await service.removeSpanFieldEdit({
            projectId: "project-1",
            traceId: "trace-1",
            spanId: "span-9",
            field: "output",
            userId: "user-2",
          }),
        ).toEqual({ outcome: "absent" });
        expect(deleteRow).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
      });
    });
  });

  describe("when saving a correction that changes nothing", () => {
    /** @scenario "A correction that changes nothing is rejected" */
    it("rejects it and never writes", async () => {
      const { service, upsert } = buildService(null);

      await expect(
        service.upsert({
          projectId: "project-1",
          traceId: "trace-1",
          patch: { version: 1, spans: [], deletedSpanIds: [] },
          userId: "user-1",
        }),
      ).rejects.toMatchObject({ code: "validation_error" });
      expect(upsert).not.toHaveBeenCalled();
    });
  });

  describe("when saving a correction that is not shaped like a trace", () => {
    /** @scenario "A correction that is not shaped like a trace is rejected" */
    it("rejects it and never writes", async () => {
      const { service, upsert } = buildService(null);

      await expect(
        service.upsert({
          projectId: "project-1",
          traceId: "trace-1",
          patch: {
            version: 1,
            spans: [{ spanId: "span-1", input: { type: "nope", value: 1 } }],
            deletedSpanIds: [],
          },
          userId: "user-1",
        }),
      ).rejects.toMatchObject({ code: "validation_error" });
      expect(upsert).not.toHaveBeenCalled();
    });
  });

  describe("given a trace nobody has corrected", () => {
    /** @scenario "A trace with no correction reads as uncorrected" */
    it("returns no correction", async () => {
      const { service } = buildService(null);

      expect(
        await service.findByTraceId({ projectId: "project-1", traceId: "trace-1" }),
      ).toBeNull();
    });
  });

  describe("when a reviewer saves a correction", () => {
    /** @scenario "Saving a correction stores it with its author" */
    it("stores the correction with its author", async () => {
      const { service, upsert } = buildService(null);

      const saved = await service.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch: {
          version: 1,
          spans: [{ spanId: "span-1", name: "cleaned up" }],
          deletedSpanIds: [],
        },
        userId: "user-1",
      });

      expect(saved.patch.spans[0]?.name).toBe("cleaned up");
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "project-1", traceId: "trace-1", userId: "user-1" }),
      );
    });

    /** @scenario "Saving again replaces the correction and records the last editor" */
    it("replaces the patch and records the last editor", async () => {
      const rows: unknown[] = [];
      const upsert = vi.fn(
        async ({ patch, userId }: { patch: TraceEditOverlayPatch; userId: string | null }) => {
          const created = rows.length === 0 ? userId : "user-1";
          rows.push(patch);
          return {
            id: "traceedit_1",
            projectId: "project-1",
            traceId: "trace-1",
            patch,
            createdById: created,
            updatedById: userId,
            createdAt: Temporal.Instant.from("2026-08-04T00:00:00.000Z"),
            updatedAt: Temporal.Instant.from("2026-08-04T00:00:01.000Z"),
            createdBy: { id: created, name: "First Reviewer", image: null },
            updatedBy: { id: userId, name: "Second Reviewer", image: null },
          } as TraceEditOverlayRow;
        },
      );
      const repository = {
        findByProjectAndTrace: vi.fn(async () => null),
        findAllByProjectAndTraces: vi.fn(async () => []),
        upsert,
        delete: vi.fn(async () => undefined),
        upsertIfUnchanged: upsert,
        deleteIfUnchanged: vi.fn(async () => true),
      };
      const service = TraceEditOverlayService.create(repository);

      await service.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch: {
          version: 1,
          spans: [{ spanId: "span-1", name: "cleaned up" }],
          deletedSpanIds: [],
        },
        userId: "user-1",
      });
      const replaced = await service.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch: { version: 1, spans: [], deletedSpanIds: ["span-noise"] },
        userId: "user-2",
      });

      expect(replaced.patch.spans).toEqual([]);
      expect(replaced.patch.deletedSpanIds).toEqual(["span-noise"]);
      expect(replaced.createdBy?.id).toBe("user-1");
      expect(replaced.updatedBy?.id).toBe("user-2");
    });

    /** @scenario "Saving a correction that changes trace metadata stores it" */
    it("stores corrected trace metadata alongside the span edits", async () => {
      const { service, upsert } = buildService(null);

      const saved = await service.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch: {
          version: 1,
          trace: { metadata: { environment: "production", reviewer: null } },
          spans: [{ spanId: "span-1", name: "cleaned up" }],
          deletedSpanIds: [],
        },
        userId: "user-1",
      });

      expect(saved.patch).toMatchObject({
        trace: { metadata: { environment: "production", reviewer: null } },
        spans: [{ spanId: "span-1", name: "cleaned up" }],
      });
      expect(upsert).toHaveBeenCalledOnce();
    });
  });

  describe("when a reviewer removes a correction", () => {
    /** @scenario "Removing a correction is idempotent and restores the original" */
    it("returns the trace to uncorrected and tolerates a second removal", async () => {
      const { service, deleteRow } = buildService(null);

      await service.delete({ projectId: "project-1", traceId: "trace-1" });
      await service.delete({ projectId: "project-1", traceId: "trace-1" });

      expect(deleteRow).toHaveBeenCalledTimes(2);
      expect(
        await service.findByTraceId({ projectId: "project-1", traceId: "trace-1" }),
      ).toBeNull();
    });
  });

  describe("given a page of traces, some corrected and some not", () => {
    /** @scenario "A page of traces fetches its corrections in one read" */
    it("returns a map keyed by trace id with only the corrected traces present", async () => {
      const findAllByProjectAndTraces = vi.fn(async () => [
        row({ version: 1, spans: [{ spanId: "span-1", name: "renamed" }], deletedSpanIds: [] }),
      ]);
      const repository = {
        findAllByProjectAndTraces,
        findByProjectAndTrace: vi.fn(async () => null),
        upsert: vi.fn(async ({ patch }: { patch: TraceEditOverlayPatch }) => row(patch)),
        delete: vi.fn(async () => undefined),
        upsertIfUnchanged: vi.fn(async ({ patch }: { patch: TraceEditOverlayPatch }) => row(patch)),
        deleteIfUnchanged: vi.fn(async () => true),
      };
      const service = TraceEditOverlayService.create(repository);

      const patches = await service.getPatchesByTraceIds({
        projectId: "project-1",
        traceIds: ["trace-1", "trace-2"],
      });

      expect(findAllByProjectAndTraces).toHaveBeenCalledWith({
        projectId: "project-1",
        traceIds: ["trace-1", "trace-2"],
      });
      expect(patches.size).toBe(1);
      expect(patches.get("trace-1")?.spans[0]?.name).toBe("renamed");
      expect(patches.has("trace-2")).toBe(false);
    });
  });
});

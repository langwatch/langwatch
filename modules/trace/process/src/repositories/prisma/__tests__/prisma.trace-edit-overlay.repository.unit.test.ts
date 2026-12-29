/**
 * @vitest-environment node
 * Tests correction row writes: dual-constraint upserts can race into duplicate inserts.
 */

import type { Prisma } from "@langwatch/prisma-client/generated";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { Temporal } from "@langwatch/time";
import type { TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { PrismaTraceEditOverlayRepository } from "../prisma.trace-edit-overlay.repository.ts";

const patch: TraceEditOverlayPatch = {
  version: 1,
  spans: [{ spanId: "span-1", name: "cleaned up" }],
  deletedSpanIds: [],
};

type RawSql = (query: Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => Promise<number>;

const uniqueViolation = () =>
  Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

const row = {
  id: "traceedit_1",
  projectId: "project-1",
  traceId: "trace-1",
  patch,
  createdById: "user-1",
  updatedById: "user-1",
  createdAt: new Date("2026-08-04T00:00:00.000Z"),
  updatedAt: new Date("2026-08-04T00:00:01.000Z"),
  createdBy: { id: "user-1", name: "First Reviewer", image: null },
  updatedBy: { id: "user-1", name: "Second Reviewer", image: null },
};

describe("saving a correction", () => {
  describe("when another reviewer inserts the first correction at the same moment", () => {
    /** @scenario "Two reviewers saving the first correction at once both succeed" */
    it("retries the losing insert as an update", async () => {
      const upsert = vi.fn().mockRejectedValueOnce(uniqueViolation());
      const update = vi.fn().mockResolvedValue(row);
      const repository = PrismaTraceEditOverlayRepository.create(
        prismaDouble({ traceEditOverlay: { upsert, update } }),
      );

      const saved = await repository.upsert({
        projectId: "project-1",
        traceId: "trace-1",
        patch,
        userId: "user-1",
      });

      expect(saved).toEqual({
        ...row,
        createdAt: Temporal.Instant.from("2026-08-04T00:00:00.000Z"),
        updatedAt: Temporal.Instant.from("2026-08-04T00:00:01.000Z"),
      });
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            projectId_traceId: { projectId: "project-1", traceId: "trace-1" },
          },
          data: { patch, updatedById: "user-1" },
        }),
      );
    });
  });

  describe("when the write fails for any other reason", () => {
    it("surfaces the failure instead of retrying", async () => {
      const upsert = vi.fn().mockRejectedValue(new Error("connection lost"));
      const update = vi.fn();
      const repository = PrismaTraceEditOverlayRepository.create(
        prismaDouble({ traceEditOverlay: { upsert, update } }),
      );

      await expect(
        repository.upsert({
          projectId: "project-1",
          traceId: "trace-1",
          patch,
          userId: "user-1",
        }),
      ).rejects.toThrow("connection lost");
      expect(update).not.toHaveBeenCalled();
    });
  });
});

describe("removing a correction only while it is unchanged", () => {
  it.each([
    [1, true],
    [0, false],
  ])(
    "asks for the version that was read, and with %i rows removed says %s",
    async (count, removed) => {
      const deleteMany = vi.fn().mockResolvedValue({ count });
      const repository = PrismaTraceEditOverlayRepository.create(
        prismaDouble({ traceEditOverlay: { deleteMany } }),
      );

      const answer = await repository.deleteIfUnchanged({
        projectId: "project-1",
        traceId: "trace-1",
        updatedAt: Temporal.Instant.from("2026-08-04T00:00:01.000Z"),
      });

      expect(answer).toBe(removed);
      expect(deleteMany).toHaveBeenCalledWith({
        where: { projectId: "project-1", traceId: "trace-1", updatedAt: row.updatedAt },
      });
    },
  );
});

describe("saving a correction only while it is unchanged", () => {
  const write = { projectId: "project-1", traceId: "trace-1", patch, userId: "user-1" };
  const changed = { code: "trace_edit_changed_meanwhile" };

  /** @scenario "A suggestion is stored only over the correction it was checked against" */
  it("asks for the version that was read, and refuses when no row is that version", async () => {
    const executeRaw = vi.fn<RawSql>().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const transaction = prismaDouble({
      $executeRaw: executeRaw,
      traceEditOverlay: { findUniqueOrThrow: vi.fn().mockResolvedValue(row) },
    });
    const repository = PrismaTraceEditOverlayRepository.create(
      prismaDouble({
        $transaction: (run: (tx: typeof transaction) => Promise<unknown>) => run(transaction),
      }),
    );
    const updatedAt = Temporal.Instant.from("2026-08-04T00:00:01.000Z");

    expect(await repository.upsertIfUnchanged({ ...write, updatedAt })).toMatchObject({ patch });
    await expect(repository.upsertIfUnchanged({ ...write, updatedAt })).rejects.toMatchObject(
      changed,
    );
    expect(executeRaw.mock.calls[0]?.slice(1)).toEqual([
      JSON.stringify(patch),
      "user-1",
      expect.any(Date),
      "project-1",
      "trace-1",
      row.updatedAt,
    ]);
  });

  /** @scenario "A suggestion is stored only over the correction it was checked against" */
  it("inserts a first correction, and refuses when another was inserted first", async () => {
    const create = vi.fn().mockResolvedValueOnce(row).mockRejectedValueOnce(uniqueViolation());
    const repository = PrismaTraceEditOverlayRepository.create(
      prismaDouble({ traceEditOverlay: { create } }),
    );

    const first = await repository.upsertIfUnchanged({ ...write, updatedAt: null });
    expect(first).toMatchObject({ patch });
    await expect(repository.upsertIfUnchanged({ ...write, updatedAt: null })).rejects.toMatchObject(
      changed,
    );
  });
});

/**
 * @vitest-environment node
 * Two saves of one trace's correction made from the same read, over real Postgres: one is stored
 * and the other is refused. Runs with LANGWATCH_TEST_DATABASE_URL.
 */
import { randomBytes } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { raceOnOneRow } from "@langwatch/test-harness/row-lock-race";
import {
  TraceEditChangedMeanwhileError,
  type TraceEditOverlayPatch,
} from "@langwatch/trace-contract";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaTraceEditOverlayRepository } from "../prisma.trace-edit-overlay.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

const named = (name: string) =>
  ({
    version: 1,
    spans: [{ spanId: "span-1", name }],
    deletedSpanIds: [],
  }) satisfies TraceEditOverlayPatch;

/** Whether a save was stored or refused as changed meanwhile; any other failure is thrown. */
async function outcomeOf(save: Promise<unknown>): Promise<"stored" | "refused"> {
  try {
    await save;
    return "stored";
  } catch (error) {
    if (error instanceof TraceEditChangedMeanwhileError) return "refused";
    throw error;
  }
}

describe.skipIf(!DB_URL)("given the Postgres trace edit overlay repository", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("trace-edit-overlay-integration"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const repository = PrismaTraceEditOverlayRepository.create(prisma);
  const projectId = `project-${randomBytes(5).toString("hex")}`;
  const storedPatch = async (traceId: string) =>
    (await repository.findByProjectAndTrace({ projectId, traceId }))?.patch;

  afterAll(async () => {
    await cleanupTestRows(prisma, [["traceEditOverlay", { projectId }]]);
    await connection.closeOnce();
  });

  describe("when two saves were made from one read of a stored correction", () => {
    /** @scenario "Of two saves made from one read, only the first is stored" */
    it("refuses the one that waited for the other to be stored", async () => {
      const target = { projectId, traceId: "trace-waiting" };
      const read = await repository.upsert({ ...target, patch: named("read"), userId: null });

      const outcomes = await raceOnOneRow<string>({
        prisma,
        table: "TraceEditOverlay",
        first: async (transaction) => {
          await transaction.traceEditOverlay.update({
            where: { projectId_traceId: target },
            data: {
              patch: named("first"),
              updatedAt: new Date(read.updatedAt.epochMilliseconds + 1),
            },
          });
          return "stored";
        },
        second: () =>
          outcomeOf(
            repository.upsertIfUnchanged({
              ...target,
              patch: named("second"),
              userId: null,
              updatedAt: read.updatedAt,
            }),
          ),
      });

      expect(outcomes).toEqual({ first: "stored", second: "refused" });
      expect(await storedPatch(target.traceId)).toEqual(named("first"));
    });

    /** @scenario "Of two saves made from one read, only the first is stored" */
    it("stores one as a new version, and the next save from that read is refused", async () => {
      const target = { projectId, traceId: "trace-stale" };
      const read = await repository.upsert({ ...target, patch: named("read"), userId: null });
      const write = { ...target, userId: "user-1", updatedAt: read.updatedAt };

      const saved = await repository.upsertIfUnchanged({ ...write, patch: named("first") });

      expect(saved).toMatchObject({ patch: named("first"), updatedById: "user-1" });
      expect(saved.updatedAt.epochMilliseconds).toBeGreaterThan(read.updatedAt.epochMilliseconds);
      expect(
        await outcomeOf(repository.upsertIfUnchanged({ ...write, patch: named("second") })),
      ).toBe("refused");
      expect(await storedPatch(target.traceId)).toEqual(named("first"));
    });
  });

  describe("when two first corrections are saved at once", () => {
    /** @scenario "Of two saves made from one read, only the first is stored" */
    it("stores one and refuses the other", async () => {
      const target = { projectId, traceId: "trace-first" };
      const write = { ...target, userId: null, updatedAt: null };

      const [one, other] = await Promise.all([
        outcomeOf(repository.upsertIfUnchanged({ ...write, patch: named("one") })),
        outcomeOf(repository.upsertIfUnchanged({ ...write, patch: named("other") })),
      ]);

      expect([one, other].toSorted()).toEqual(["refused", "stored"]);
      expect(await storedPatch(target.traceId)).toEqual(named(one === "stored" ? "one" : "other"));
    });
  });
});

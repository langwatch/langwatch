/**
 * @vitest-environment node
 * Archive, restore and GDPR erasure on the built pipelines, over ClickHouse and each requests tier,
 * with the queue's lag and retries stepped by the test. Who may ask is proven over the live api
 * (apps/api/src/__tests__/trace-removal.integration.test.ts). Spec: trace-removal.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { EVENT_LOG_ERASURE_MAX_AGGREGATES } from "@langwatch/eventing/server";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import {
  type FiledProject,
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNERS,
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
} from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { traceQueryClientFor } from "../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startOwnTraceClickHouse,
  testClickHouseConfigured,
} from "../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseTraceErasureStorageRepository } from "../../../repositories/clickhouse/clickhouse.trace-erasure-storage.repository.ts";
import { ClickHouseTraceRemovalRepository } from "../../../repositories/clickhouse/clickhouse.trace-removal.repository.ts";
import { MemoryTraceErasureRequestRepository } from "../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { PrismaTraceErasureRequestRepository } from "../../../repositories/prisma/prisma.trace-erasure-request.repository.ts";
import type {
  TraceErasureRequestRecord,
  TraceErasureRequestRepository,
} from "../repositories/trace-erasure-request.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import { filedTraceCountOf } from "../rules/trace-erasure-request.rules.ts";
import { chunkTraceIds, TRACE_ERASURE_KSUID_RESOURCE } from "../rules/trace-removal.rules.ts";
import { TraceErasedWriteService } from "../services/trace-erased-write.service.ts";
import { TraceErasureFailedService } from "../services/trace-erasure-failed.service.ts";
import { TraceErasureRepeatService } from "../services/trace-erasure-repeat.service.ts";
import { TraceRemovalService } from "../services/trace-removal.service.ts";
import { TraceRemovalStorage } from "./support/trace-removal.clickhouse.ts";
import { traceRemovalHarness, type TraceRemovalHarness } from "./support/trace-removal.harness.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

const run = nanoid(8).toLowerCase();
const ORG = `org-removal-${run}`;
const SUPPORT = `support-agent-${run}`;
const TRIAGE = `triage-${run}`;
const ANA = "user-ana";
/** Enough rounds for every retry to be spent and the facts they leave to fold. */
const ALL_RETRIES = TRACE_ERASURE_CHUNK_ATTEMPTS + 3;

const trace = (name: string) => `${name}-${run}-${nanoid(6)}`;

describe.skipIf(!DB_URL || !testClickHouseConfigured()).each(["postgres", "memory"] as const)(
  "given ACME's traces, requests kept in %s",
  (tier) => {
    let openClickHouse: Awaited<ReturnType<typeof startOwnTraceClickHouse>>;
    let ch: ClickHouseClient;
    let prisma: PrismaClient | undefined;
    let requests: TraceErasureRequestRepository;
    let removals: TraceRemovalRepository;
    let storage: TraceRemovalStorage;
    const open: TraceRemovalHarness[] = [];

    beforeAll(async () => {
      openClickHouse = await startOwnTraceClickHouse({ suite: "trace-removal" });
      ch = openClickHouse();
      storage = new TraceRemovalStorage(ch);
      removals = ClickHouseTraceRemovalRepository.create(traceQueryClientFor(ch));
      if (tier === "memory") {
        requests = MemoryTraceErasureRequestRepository.create();
        return;
      }
      prisma = PrismaConnectionService.create({
        guard: PrismaTenancyGuardService.create(),
        logger: createLogger("trace-removal-integration"),
      }).connect(
        PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }),
      ).client as PrismaClient;
      requests = PrismaTraceErasureRequestRepository.create(prisma);
    });

    afterEach(async () => {
      await Promise.all(open.splice(0).map((harness) => harness.close()));
    });

    afterAll(async () => {
      await prisma?.traceErasureRequest.deleteMany({ where: { organizationId: ORG } });
      await prisma?.$disconnect();
    });

    function compose({ erasureClient = ch }: { erasureClient?: ClickHouseClient } = {}) {
      const erasureStorage = ClickHouseTraceErasureStorageRepository.create(
        traceQueryClientFor(erasureClient, { mutationWaitMs: erasureClient === ch ? 10_000 : 100 }),
      );
      const harness = traceRemovalHarness({ removals, requests, storage: erasureStorage });
      open.push(harness);
      const { commands, queue } = harness;
      const removal = TraceRemovalService.create({
        authz: { authorizeContentPermission: async () => {} },
        removals,
        retention: { getRetentionDays: async () => 90 },
        users: { getProfiles: async () => [] },
        commands,
      });
      const admin = { projectId: SUPPORT, callerUserId: ANA };
      const recordOf = async (requestId: string): Promise<TraceErasureRequestRecord> => {
        const record = await requests.findById({ organizationId: ORG, requestId });
        if (!record) throw new Error(`no record of ${requestId}`);
        return record;
      };
      return {
        ...harness,
        recordOf,
        archive: (traceIds: string[]) => removal.archiveTraces({ ...admin, traceIds }),
        restore: (traceIds: string[]) => removal.restoreTraces({ ...admin, traceIds }),
        stateOf: async (traceId: string) =>
          (await removal.traceRemovalState({ projectId: SUPPORT, traceId })).state,
        /** Files a request as the api does: selected traces are marked with it. */
        deleteForever: async (
          traceIds: string[],
          marking: { tracesFromMs?: number } = {},
        ): Promise<string> => {
          const requestId = generate(TRACE_ERASURE_KSUID_RESOURCE).toString();
          const chunks = chunkTraceIds(traceIds);
          await commands.erasure.requestErasure.send({
            tenantId: ORG,
            requestId,
            organizationId: ORG,
            requestedByUserId: ANA,
            reference: "DSR-2291",
            subject: { kind: "traces", userId: null },
            source: "drawer",
            projectIds: [SUPPORT],
            traceCount: traceIds.length,
            selected: chunks.map((chunk, index) => ({
              projectId: SUPPORT,
              traceIds: chunk,
              chunk: { index, count: chunks.length },
              ...marking,
            })),
          });
          return requestId;
        },
        /** Files a person's request, whose traces the worker marks. */
        deletePerson: async ({
          userId,
          projectIds,
          traceCount,
          filed,
        }: {
          userId: string;
          projectIds: string[];
          traceCount: number;
          /** What filing counted per project; absent as on a request filed before #11118. */
          filed?: FiledProject[];
        }): Promise<string> => {
          const requestId = generate(TRACE_ERASURE_KSUID_RESOURCE).toString();
          await commands.erasure.requestErasure.send({
            tenantId: ORG,
            requestId,
            organizationId: ORG,
            requestedByUserId: ANA,
            reference: "DSR-3001",
            subject: { kind: "user_id", userId },
            source: "settings",
            projectIds,
            traceCount,
            ...(filed && { filed }),
            selected: [],
          });
          return requestId;
        },
        retry: async (requestId: string) =>
          harness.recovery.retryFailedChunks({
            record: await recordOf(requestId),
            callerUserId: ANA,
          }),
        /** The owners whose rows the request's events say are erased. */
        erasedOwners: async (requestId: string): Promise<string[]> => {
          const events = await harness.eventsOf({ organizationId: ORG, requestId });
          return events
            .filter((event) => event.type === "lw.trace_erasure.traces_erased")
            .map((event) => (event.data as { owner: string }).owner);
        },
        repeats: TraceErasureRepeatService.create({
          removals,
          requests,
          storage: erasureStorage,
          commands,
        }),
        failed: TraceErasureFailedService.create({ requests, recovery: harness.recovery }),
        settle: () => queue.drain({ rounds: ALL_RETRIES }),
      };
    }

    async function seeded(name: string, count = 1): Promise<string[]> {
      const traceIds = Array.from({ length: count }, () => trace(name));
      await storage.seedTraces({ projectId: SUPPORT, traceIds });
      return traceIds;
    }

    const inSupport = (traceIds: readonly string[]) => ({ projectId: SUPPORT, traceIds });
    const summariesLeft = (traceIds: readonly string[]) =>
      storage.countRows({ table: "trace_summaries", ...inSupport(traceIds) });
    const kindsOf = (record: TraceErasureRequestRecord) =>
      record.timeline.map((entry) => entry.kind);

    describe("when Ana archives three traces from the selection bar", () => {
      /** @scenario Archiving several traces from the selection bar archives each of them */
      /** @scenario Archives are not listed as erasure requests */
      it("hides each of them and files no erasure request", async () => {
        const { archive, settle } = compose();
        const traceIds = await seeded("test", 3);
        const listed = () => requests.findByOrganization({ organizationId: ORG, limit: 1_000 });
        const before = await listed();

        expect((await archive(traceIds)).archived).toBe(3);
        await settle();

        expect(await storage.readable(inSupport(traceIds))).toEqual([]);
        expect(await listed()).toEqual(before);
      });
    });

    describe("when Ana undoes an archive the worker has not written yet", () => {
      /** @scenario Undo right after an archive keeps the trace visible */
      it.each([
        ["archive first", false],
        ["restore first", true],
      ])("keeps the trace visible when the worker runs the %s", async (_order, newestFirst) => {
        const { archive, restore, queue, stateOf } = compose();
        const [traceId] = (await seeded("undo")) as [string];

        await archive([traceId]);
        // Undo is a click of a person, later than the archive by the clock.
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(await restore([traceId])).toEqual({ restored: 1 });
        await queue.drain({ newestFirst });

        expect(await stateOf(traceId)).toBe("visible");
        expect(await storage.readable(inSupport([traceId]))).toEqual([traceId]);
      });
    });

    describe("when Ana deletes a trace forever (GDPR) and the worker has marked it", () => {
      /** @scenario Deleting a trace forever hides it at once and records an erasure request */
      /** @scenario A trace already deleted forever cannot be restored */
      it("hides it, records the request, and refuses to restore it", async () => {
        const { deleteForever, queue, recordOf, restore, stateOf, faults } = compose();
        const [traceId] = (await seeded("jane")) as [string];
        faults.storageErase = 1;

        const requestId = await deleteForever([traceId]);
        await queue.drain();

        expect(await summariesLeft([traceId])).toBe(1);
        expect(await storage.readable(inSupport([traceId]))).toEqual([]);
        expect(await stateOf(traceId)).toBe("deleted");
        expect(await recordOf(requestId)).toMatchObject({
          traceCount: 1,
          reference: "DSR-2291",
          requestedByUserId: ANA,
          projectIds: [SUPPORT],
        });
        await expect(restore([traceId])).rejects.toMatchObject({ code: "trace_deleted" });
      });
    });

    describe("when a restore is handled after the trace was deleted forever", () => {
      /** @scenario A restore handled after a delete never brings the trace back */
      it("stays hidden and deleted, also once ClickHouse merged its rows", async () => {
        const { archive, deleteForever, restore, settle, queue, stateOf, faults } = compose();
        const [traceId] = (await seeded("raced")) as [string];
        await archive([traceId]);
        await settle();
        faults.storageErase = ALL_RETRIES;

        // The mark is still queued, so the restore reads an archived trace and is accepted.
        await deleteForever([traceId]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(await restore([traceId])).toEqual({ restored: 1 });
        await queue.drain();

        for (const merge of [async () => {}, () => storage.mergeRemovals()]) {
          await merge();
          expect(await stateOf(traceId)).toBe("deleted");
          expect(await storage.readable(inSupport([traceId]))).toEqual([]);
          expect(
            await removals.findErasedTraceIds({ tenantId: SUPPORT, traceIds: [traceId] }),
          ).toEqual(new Set([traceId]));
        }
        expect(await archive([traceId])).toEqual({ archived: 0, eraseAt: null });
      });
    });

    describe("when Ana archives 3 of the month's 10 traces and deletes 2 forever (GDPR)", () => {
      /** @scenario Removed traces stay on usage and the invoice */
      it("still counts all 10 traces on both billing meters after the erase", async () => {
        const { archive, deleteForever, settle } = compose();
        const traceIds = await seeded("billed", 10);
        const organizationId = await storage.billTraces(inSupport(traceIds));
        expect(await storage.billedUsage(organizationId)).toEqual({ events: 10, traces: 10 });
        const deleted = traceIds.slice(3, 5);

        await archive(traceIds.slice(0, 3));
        await deleteForever(deleted);
        await settle();

        expect(await summariesLeft(deleted)).toBe(0);
        expect(await summariesLeft(traceIds)).toBe(8);
        expect(await storage.billedUsage(organizationId)).toEqual({ events: 10, traces: 10 });
      });
    });

    describe("when a trace is stored again after its erasure finished", () => {
      /** @scenario Rows stored after an erasure finished are found and erased by repeating it */
      it("counts its rows, then erases them with a new request", async () => {
        const { deleteForever, repeats, settle, recordOf } = compose();
        const [late, clean] = (await seeded("late", 2)) as [string, string];
        const requestId = await deleteForever([late, clean]);
        await settle();
        const check = ({ start }: { start: boolean }) =>
          repeats.repeatErasures({ organizationId: ORG, start });
        expect((await check({ start: false })).projects).toEqual([]);

        await storage.seedTraces({ projectId: SUPPORT, traceIds: [late] });
        // Its summary, its span, its event and the event's entry in the id index.
        expect(await check({ start: false })).toMatchObject({
          projects: [{ projectId: SUPPORT, traces: 1, rows: 4 }],
          requests: [{ requestId, traces: 1, repeatedAs: null }],
        });
        const [repeated] = (await check({ start: true })).requests;
        await settle();

        expect((await check({ start: false })).projects).toEqual([]);
        expect(await summariesLeft([late])).toBe(0);
        expect(await recordOf(repeated?.repeatedAs ?? "")).toMatchObject({
          status: "done",
          traceCount: 1,
          requestedByUserId: ANA,
        });
      });
    });

    describe("when an attempt stored rows after the erasure and never checked", () => {
      /** @scenario A worker that stops after storing a deleted trace leaves nothing once retried */
      it("erases them when the write is delivered again", async () => {
        const { deleteForever, settle } = compose();
        const [late, other] = (await seeded("late", 2)) as [string, string];
        await deleteForever([late]);
        await settle();
        await storage.seedTraces({ projectId: SUPPORT, traceIds: [late] });
        expect(await summariesLeft([late])).toBe(1);
        const written: string[] = [];

        await TraceErasedWriteService.create({
          removals,
          storage: ClickHouseTraceErasureStorageRepository.create(traceQueryClientFor(ch)),
        }).write({
          tenantId: SUPPORT,
          records: [late, other],
          traceIdOf: (traceId) => traceId,
          write: async (kept) => void written.push(...kept),
        });

        expect(await summariesLeft([late])).toBe(0);
        expect(await summariesLeft([other])).toBe(1);
        expect(written).toEqual([other]);
      });
    });

    describe("when all that is left of a deleted trace is one kind of row", () => {
      const inLog = { tenantId: SUPPORT, aggregateType: "trace" };

      async function lateWriteOf(traceId: string): Promise<void> {
        await TraceErasedWriteService.create({
          removals,
          storage: ClickHouseTraceErasureStorageRepository.create(traceQueryClientFor(ch)),
        }).write({
          tenantId: SUPPORT,
          records: [traceId],
          traceIdOf: (id) => id,
          write: async () => undefined,
        });
      }

      async function erased(name: string): Promise<string> {
        const { deleteForever, settle } = compose();
        const [traceId] = (await seeded(name)) as [string];
        await deleteForever([traceId]);
        await settle();
        return traceId;
      }

      /** @scenario A retried write finds whatever kind of row the deleted trace still has */
      it.each(["trace", "trace_collector_evaluation"])(
        "erases a %s event stored late",
        async (aggregateType) => {
          const traceId = await erased("event-left");
          const events = { tenantId: SUPPORT, aggregateType, aggregateIds: [traceId] };
          await storage.seedEvents(events);
          expect(await storage.countEvents(events)).toBe(1);

          await lateWriteOf(traceId);

          expect(await storage.countEvents(events)).toBe(0);
          expect(await storage.countIndexedEvents(events)).toBe(0);
        },
      );

      /** @scenario A retried write finds whatever kind of row the deleted trace still has */
      it("erases the event id index row that a failed delete left alone", async () => {
        const traceId = await erased("index-left");
        await storage.seedIndexedEvents({ ...inLog, aggregateIds: [traceId] });
        expect(await storage.countIndexedEvents({ ...inLog, aggregateIds: [traceId] })).toBe(1);

        await lateWriteOf(traceId);

        expect(await storage.countIndexedEvents({ ...inLog, aggregateIds: [traceId] })).toBe(0);
      });
    });

    describe("when a write names more deleted traces than one event delete takes", () => {
      /** @scenario Over a thousand deleted traces do not hold up a write of the others */
      it("stores the other trace, and erases what the last of them still had", async () => {
        const [late, other] = (await seeded("many", 2)) as [string, string];
        const empty = Array.from({ length: EVENT_LOG_ERASURE_MAX_AGGREGATES }, () => randomUUID());
        const deleted = [...empty, late];
        await removals.insertRows({
          tenantId: SUPPORT,
          rows: deleted.map((traceId) => ({
            tenantId: SUPPORT,
            traceId,
            state: "deleted",
            occurredAt: Date.now(),
            removedAt: Date.now(),
            removedByUserId: ANA,
            eraseAt: null,
            requestId: "traceerasure_many",
            updatedAt: Date.now(),
          })),
        });
        const written: string[] = [];

        await TraceErasedWriteService.create({
          removals,
          storage: ClickHouseTraceErasureStorageRepository.create(traceQueryClientFor(ch)),
        }).write({
          tenantId: SUPPORT,
          records: [...deleted, other],
          traceIdOf: (traceId) => traceId,
          write: async (kept) => void written.push(...kept),
        });

        expect(written).toEqual([other]);
        expect(await summariesLeft([late])).toBe(0);
        expect(await summariesLeft([other])).toBe(1);
      });
    });

    describe("when the store is asked which marks are old enough", () => {
      /** @scenario Traces recorded as deleted late are erased once every process knows of it */
      it("names a mark from the moment it was written, not before", async () => {
        const traceId = trace("aged");
        const writtenAt = Date.now();
        await removals.insertRows({
          tenantId: SUPPORT,
          rows: [
            {
              tenantId: SUPPORT,
              traceId,
              state: "deleted",
              occurredAt: writtenAt - 60_000,
              removedAt: writtenAt - 60_000,
              removedByUserId: ANA,
              eraseAt: null,
              requestId: "traceerasure_aged",
              updatedAt: writtenAt,
            },
          ],
        });
        const markedBy = async (at: number) => [
          ...(await removals.findErasedTraceIds({
            tenantId: SUPPORT,
            traceIds: [traceId],
            markedBy: at,
          })),
        ];

        expect(await markedBy(writtenAt - 1)).toEqual([]);
        expect(await markedBy(writtenAt)).toEqual([traceId]);
        expect(await markedBy(writtenAt + 1)).toEqual([traceId]);
      });
    });

    describe("when more traces are erased at once than one event delete takes", () => {
      /** @scenario Over a thousand traces are erased in one call */
      it("erases the rows and events of every one of them", async () => {
        const traceIds = await seeded("bulk", EVENT_LOG_ERASURE_MAX_AGGREGATES + 1);
        const [kept] = await seeded("bulk-kept");
        const events = { tenantId: SUPPORT, aggregateType: "trace", aggregateIds: traceIds };
        expect(await summariesLeft(traceIds)).toBe(traceIds.length);
        expect(await storage.countEvents(events)).toBe(traceIds.length);

        await ClickHouseTraceErasureStorageRepository.create(traceQueryClientFor(ch)).eraseTraces({
          tenantId: SUPPORT,
          traceIds,
        });

        expect(await summariesLeft(traceIds)).toBe(0);
        expect(await storage.countEvents(events)).toBe(0);
        expect(await summariesLeft([kept ?? ""])).toBe(1);
      });
    });

    describe("when the erasure job runs for a marked request", () => {
      /** @scenario The background job erases the trace's rows from storage */
      /** @scenario The erasure moves through its statuses in order */
      it("erases the trace's rows and events, keeps the rest, and finishes as done", async () => {
        const { deleteForever, settle, recordOf, erasedOwners } = compose();
        const [traceId, kept] = (await seeded("erase", 2)) as [string, string];
        // The project's usage milestones live on another aggregate of the same log.
        const milestones = { aggregateType: "trace_project", aggregateIds: [SUPPORT] };
        await storage.seedEvents({ tenantId: SUPPORT, ...milestones });
        const milestonesBefore = await storage.countEvents({ tenantId: SUPPORT, ...milestones });

        const evaluations = (aggregateIds: string[]) => ({
          tenantId: SUPPORT,
          aggregateType: "trace_collector_evaluation",
          aggregateIds,
        });
        await storage.seedEvents(evaluations([traceId, kept]));

        const requestId = await deleteForever([traceId]);
        await settle();

        expect(await storage.countEvents(evaluations([traceId]))).toBe(0);
        expect(await storage.countEvents(evaluations([kept]))).toBe(1);
        for (const table of ["trace_summaries", "stored_spans"] as const) {
          expect(await storage.countRows({ table, ...inSupport([traceId]) })).toBe(0);
          expect(await storage.countRows({ table, ...inSupport([kept]) })).toBe(1);
        }
        const traceEvents = (aggregateIds: string[]) =>
          storage.countEvents({ tenantId: SUPPORT, aggregateType: "trace", aggregateIds });
        expect(await traceEvents([traceId])).toBe(0);
        expect(await traceEvents([kept])).toBe(1);
        expect(await storage.countEvents({ tenantId: SUPPORT, ...milestones })).toBe(
          milestonesBefore,
        );
        expect(new Set(await erasedOwners(requestId))).toEqual(new Set(TRACE_ERASURE_OWNERS));
        const record = await recordOf(requestId);
        expect(record).toMatchObject({
          status: "done",
          erasedTraceCount: 1,
          finishedAt: expect.any(Number),
        });
        expect(kindsOf(record)).toEqual([
          "requested",
          "marked",
          "erasing_started",
          "project_erased",
          "done",
        ]);
      });
    });

    describe("when the storage delete fails once", () => {
      /** @scenario A failed erasure is retried and never reported done */
      it("stays unfinished after the failure and is done only after the retry erased it", async () => {
        const { deleteForever, queue, recordOf, faults, settle } = compose();
        const traceIds = await seeded("retry");
        faults.storageErase = 1;

        const requestId = await deleteForever(traceIds);
        await queue.drain();

        expect(queue.failures.map(({ error }) => String(error))).toContain(
          "Error: ClickHouse refused the delete",
        );
        expect((await recordOf(requestId)).status).toBe("erasing");
        expect(await summariesLeft(traceIds)).toBe(1);

        await settle();

        expect((await recordOf(requestId)).status).toBe("done");
        expect(await summariesLeft(traceIds)).toBe(0);
      });
    });

    describe("when a storage delete runs longer than every attempt waits", () => {
      /** @scenario A delete that outlasts one attempt keeps the request erasing until it is done */
      it("stays erasing past the last attempt, and is done from the one delete it sent", async () => {
        const impatient = openClickHouse({ requestTimeoutMs: 5_000 });
        const { deleteForever, recordOf, settle, queue } = compose({ erasureClient: impatient });
        const traceIds = await seeded("slow-delete");
        await ch.command({ query: "SYSTEM STOP MERGES stored_spans" });
        let requestId: string;
        try {
          requestId = await deleteForever(traceIds);
          await queue.drain({ rounds: ALL_RETRIES });

          expect((await recordOf(requestId)).status).toBe("erasing");
          expect(await storage.countDeletes({ table: "stored_spans", traceIds })).toBe(1);
        } finally {
          await ch.command({ query: "SYSTEM START MERGES stored_spans" });
        }
        await expect
          .poll(() => storage.countRows({ table: "stored_spans", ...inSupport(traceIds) }), {
            timeout: 30_000,
          })
          .toBe(0);
        // The events are deleted after the rows, and may take more attempts than one drain gives.
        await expect
          .poll(() => settle().then(async () => (await recordOf(requestId)).status), {
            timeout: 60_000,
          })
          .toBe("done");

        const done = await recordOf(requestId);
        expect(kindsOf(done)).not.toContain("failed");
        expect(await storage.countDeletes({ table: "stored_spans", traceIds })).toBe(1);
        await impatient.close();
      }, 120_000);
    });

    describe("when trace's own rows are erased but the media delete fails once", () => {
      /** @scenario Deleting forever also erases the traces' stored media */
      /** @scenario The request is done only when every owner erased every chunk */
      it("stays erasing with trace's part recorded, and is done once the media are erased", async () => {
        const { deleteForever, queue, recordOf, media, erasedOwners, settle } = compose();
        const [traceId, kept] = (await seeded("media", 2)) as [string, string];
        const own = { projectId: SUPPORT, objectId: `own-${traceId}` };
        const shared = { projectId: SUPPORT, objectId: `shared-${traceId}` };
        await media.storePicture({ ...own, traceIds: [traceId] });
        await media.storePicture({ ...shared, traceIds: [traceId, kept] });
        media.refuseDeletes(1);

        const requestId = await deleteForever([traceId]);
        await queue.drain();

        expect(await erasedOwners(requestId)).toContain("trace");
        expect(await erasedOwners(requestId)).not.toContain("stored-object");
        expect((await recordOf(requestId)).status).toBe("erasing");
        expect(await summariesLeft([traceId])).toBe(0);

        await settle();

        expect(await media.holdsBytes(own)).toBe(false);
        expect(await media.holdsBytes(shared)).toBe(true);
        expect((await recordOf(requestId)).status).toBe("done");
      });
    });

    describe("when staff look for the request evaluation gave up on, and retry it", () => {
      /** @scenario Staff find a failed request and retry it */
      it("lists it without error text or trace ID, asks evaluation again and finishes", async () => {
        const { deleteForever, recordOf, faults, settle, failed, askedOwners } = compose();
        const traceIds = await seeded("evaluation-stuck-staff");
        faults.owners.evaluation = TRACE_ERASURE_CHUNK_ATTEMPTS;
        const requestId = await deleteForever(traceIds);
        await settle();
        const listed = async () =>
          (await failed.findFailedErasures({ organizationId: ORG })).filter(
            (request) => request.requestId === requestId,
          );

        const [found] = await listed();
        expect(found).toMatchObject({
          retries: 0,
          traceCount: 1,
          projects: [
            {
              projectId: SUPPORT,
              failedChunks: 1,
              failedOwners: ["evaluation"],
              isMarkingStopped: false,
            },
          ],
        });
        expect(JSON.stringify(found)).not.toContain("refused the delete");
        expect(JSON.stringify(found)).not.toContain(traceIds[0]);
        const asked = askedOwners.length;

        await failed.retryFailedErasure({ organizationId: ORG, requestId, callerUserId: ANA });
        await settle();

        expect(askedOwners.slice(asked)).toEqual(["evaluation"]);
        expect((await recordOf(requestId)).status).toBe("done");
        expect(await listed()).toEqual([]);
      });

      /** @scenario Failed requests are listed oldest first */
      it("lists the request filed first before the one filed later", async () => {
        const { deleteForever, faults, settle, failed } = compose();
        const filed: string[] = [];
        for (const seed of ["stuck-older", "stuck-newer"]) {
          faults.owners.evaluation = TRACE_ERASURE_CHUNK_ATTEMPTS;
          filed.push(await deleteForever(await seeded(seed)));
          await settle();
        }

        const listed = await failed.findFailedErasures({ organizationId: ORG });

        expect(listed.map(({ requestId }) => requestId).filter((id) => filed.includes(id))).toEqual(
          filed,
        );
      });
    });

    describe("when evaluation's delete keeps failing through every retry", () => {
      /** @scenario An owner that keeps failing marks the request failed, naming the owner */
      /** @scenario Retrying a request failed by one owner asks only that owner again */
      it("reads failed naming evaluation, and a retry asks evaluation alone and finishes", async () => {
        const harness = compose();
        const { deleteForever, recordOf, faults, settle, retry, queue } = harness;
        const traceIds = await seeded("evaluation-stuck");
        faults.owners.evaluation = TRACE_ERASURE_CHUNK_ATTEMPTS;

        const requestId = await deleteForever(traceIds);
        await settle();

        expect(queue.stagedCount).toBe(0);
        const failed = await recordOf(requestId);
        expect(failed.status).toBe("failed");
        expect(failed.timeline.at(-1)).toMatchObject({
          kind: "failed",
          projectId: SUPPORT,
          owner: "evaluation",
          detail: "evaluation refused the delete",
        });
        const chunk = failed.progress[SUPPORT]?.chunks["0"];
        expect(chunk?.failure?.owners).toEqual(["evaluation"]);
        expect(new Set(chunk?.erasedBy)).toEqual(
          new Set(TRACE_ERASURE_OWNERS.filter((owner) => owner !== "evaluation")),
        );
        const asked = harness.askedOwners.length;

        expect((await retry(requestId)).retriedChunkCount).toBe(1);
        await settle();

        expect(harness.askedOwners.slice(asked)).toEqual(["evaluation"]);
        expect(harness.erasedByTrace).toEqual([traceIds]);
        expect((await recordOf(requestId)).status).toBe("done");
      });
    });

    describe("when the storage delete keeps failing through every retry", () => {
      /** @scenario An erasure whose retries run out reads Failed */
      /** @scenario Retrying a failed erasure marks its failed traces again and finishes it */
      it("records the request failed, then a retry erases the traces and finishes it", async () => {
        const { deleteForever, recordOf, faults, settle, retry, queue } = compose();
        const traceIds = await seeded("stuck");
        faults.storageErase = TRACE_ERASURE_CHUNK_ATTEMPTS;

        const requestId = await deleteForever(traceIds);
        await settle();

        expect(queue.stagedCount).toBe(0);
        const failed = await recordOf(requestId);
        expect(failed.status).toBe("failed");
        expect(failed.timeline.at(-1)).toMatchObject({
          kind: "failed",
          projectId: SUPPORT,
          detail: "ClickHouse refused the delete",
        });
        expect(await summariesLeft(traceIds)).toBe(1);
        expect(await storage.readable(inSupport(traceIds))).toEqual([]);

        expect((await retry(requestId)).retriedChunkCount).toBe(1);
        await queue.drain();
        expect((await retry(requestId)).retriedChunkCount).toBe(0);
        await settle();

        const done = await recordOf(requestId);
        expect(kindsOf(done)).toEqual([
          "requested",
          "marked",
          "erasing_started",
          "failed",
          "retried",
          "project_erased",
          "done",
        ]);
        expect(await summariesLeft(traceIds)).toBe(0);
      });
    });

    describe("when a failed request whose traces were marked with a start date is retried", () => {
      /** @scenario A retry keeps the date the traces start from */
      it("marks them again with the same date", async () => {
        const { deleteForever, faults, settle, retry, eventsOf } = compose();
        const traceIds = await seeded("dated");
        faults.storageErase = TRACE_ERASURE_CHUNK_ATTEMPTS;
        const tracesFromMs = 1_700_000_000_000;
        const requestId = await deleteForever(traceIds, { tracesFromMs });
        await settle();

        await retry(requestId);
        await settle();

        const events = await eventsOf({ organizationId: ORG, requestId });
        const marked = events.filter((event) => event.type === "lw.trace_erasure.traces_marked");
        expect(marked.map((event) => event.data)).toEqual([
          expect.objectContaining({ traceIds, tracesFromMs }),
          expect.objectContaining({ traceIds, tracesFromMs }),
        ]);
      });
    });

    describe("given a person with more traces than one page in support-agent and one in triage", () => {
      const supportCount = TRACE_REMOVAL_EVENT_CHUNK_SIZE + 2;

      async function seedPerson() {
        const userId = `Cust_${nanoid(6)}`;
        const support = Array.from({ length: supportCount }, () => trace("person"));
        const triage = trace("person");
        await storage.seedTraces({ projectId: SUPPORT, traceIds: support, userId });
        await storage.seedTraces({ projectId: TRIAGE, traceIds: [triage], userId });
        const filing = {
          userId,
          projectIds: [SUPPORT, TRIAGE],
          traceCount: supportCount + 1,
        };
        return { filing, support, triage };
      }
      const hiddenInSupport = async (support: string[]) =>
        support.length - (await storage.readable(inSupport(support))).length;

      /** @scenario A person's traces are marked by the worker, page by page */
      /** @scenario The erasure record keeps the user ID as typed and no trace content */
      it("marks and erases every page of both projects under one request", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const { filing, support, triage } = await seedPerson();

        const requestId = await deletePerson(filing);
        await settle();

        const record = await recordOf(requestId);
        expect(record).toMatchObject({
          status: "done",
          subjectUserId: filing.userId,
          traceCount: supportCount + 1,
          erasedTraceCount: supportCount + 1,
        });
        expect(kindsOf(record)).toEqual([
          "requested",
          "marked",
          "erasing_started",
          "project_erased",
          "project_erased",
          "done",
        ]);
        const times = record.timeline.map((entry) => entry.at);
        expect(times).toEqual(times.toSorted((a, b) => a - b));
        expect(await summariesLeft(support)).toBe(0);
        expect(
          await storage.countRows({
            table: "trace_summaries",
            projectId: TRIAGE,
            traceIds: [triage],
          }),
        ).toBe(0);
        expect(
          JSON.stringify(record, (_key, value) =>
            typeof value === "bigint" ? String(value) : value,
          ),
        ).not.toMatch(/jane@acme\.com|Here is the order|span-/);
      }, 60_000);

      /** @scenario Marking that stops part way goes on from the page it stopped at */
      it("goes on from the failed page on its next delivery", async () => {
        const { deletePerson, settle, queue, recordOf, faults } = compose();
        const { filing, support } = await seedPerson();
        faults.userPage = 1;

        const requestId = await deletePerson(filing);
        await queue.drain();

        expect(await hiddenInSupport(support)).toBe(TRACE_REMOVAL_EVENT_CHUNK_SIZE);
        expect((await recordOf(requestId)).status).not.toBe("done");

        await settle();

        expect(await hiddenInSupport(support)).toBe(supportCount);
        expect((await recordOf(requestId)).status).toBe("done");
      }, 60_000);

      /** @scenario Marking that keeps failing reads Failed, and Retry marks the rest */
      it("reads failed once its retries are spent, and a retry marks and erases the rest", async () => {
        const { deletePerson, settle, recordOf, faults, retry, queue } = compose();
        const { filing, support } = await seedPerson();
        // Both projects read a second page, and each must fail every time.
        faults.userPage = 2 * TRACE_ERASURE_CHUNK_ATTEMPTS;

        const requestId = await deletePerson(filing);
        await settle();

        expect(queue.stagedCount).toBe(0);
        const failed = await recordOf(requestId);
        expect(failed.status).toBe("failed");
        expect(failed.timeline.at(-1)).toMatchObject({
          kind: "failed",
          owner: "marking",
          detail: "ClickHouse refused the read",
        });
        expect(await storage.readable(inSupport(support))).toHaveLength(2);

        expect((await retry(requestId)).retriedChunkCount).toBe(2);
        await settle();

        expect(await summariesLeft(support)).toBe(0);
        const done = await recordOf(requestId);
        expect(done).toMatchObject({ status: "done", traceCount: supportCount + 1 });
      }, 60_000);
    });

    describe("given a project whose last trace of the person left before marking began", () => {
      /** @scenario A person's traces are marked by the worker, page by page */
      it("finishes with the traces the other project holds", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const userId = `Cust_${nanoid(6)}`;
        const traceIds = [trace("alone")];
        await storage.seedTraces({ projectId: SUPPORT, traceIds, userId });

        const requestId = await deletePerson({
          userId,
          projectIds: [SUPPORT, TRIAGE],
          traceCount: 2,
        });
        await settle();

        expect(await recordOf(requestId)).toMatchObject({ status: "done", traceCount: 1 });
        expect(await summariesLeft(traceIds)).toBe(0);
      });
    });

    describe("given a person's erasure filed with 5 traces in support-agent", () => {
      async function filePerson() {
        const userId = `Cust_${nanoid(6)}`;
        const traceIds = Array.from({ length: 5 }, () => trace("filed")).toSorted();
        await storage.seedTraces({ projectId: SUPPORT, traceIds, userId });
        const [held] = await removals.countByUserId({ tenantIds: [SUPPORT], userId });
        const fromOccurredAt = held?.firstOccurredAt ?? null;
        const toOccurredAt = held?.lastOccurredAt ?? null;
        if (fromOccurredAt === null || toOccurredAt === null) {
          throw new Error("the seeded traces are not readable");
        }
        const window = { fromOccurredAt, toOccurredAt };
        const filing = {
          userId,
          projectIds: [SUPPORT],
          traceCount: 5,
          filed: [{ projectId: SUPPORT, traceCount: 5, window, markedForPerson: 0 }],
        };
        return { filing, traceIds };
      }
      /** Sets the user ID every summary row of these traces carries, as a newer row would. */
      async function setUserId({ traceIds, userId }: { traceIds: string[]; userId: string }) {
        await ch.command({
          query: `ALTER TABLE trace_summaries
            UPDATE Attributes = mapUpdate(Attributes, map('langwatch.user_id', {userId:String}))
            WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
          query_params: { tenantId: SUPPORT, traceIds, userId },
          clickhouse_settings: { mutations_sync: "2" },
        });
      }
      const filed5 = { recorded: true, traceCount: 5 };

      /** @scenario A person's first marking read that finds nothing is read again, and every trace is erased */
      it("reads again after an empty first read, and marks and erases all 5", async () => {
        const { deletePerson, settle, recordOf, faults } = compose();
        const { filing, traceIds } = await filePerson();
        faults.emptyFirstPage = 1;

        const requestId = await deletePerson(filing);
        await settle();

        const record = await recordOf(requestId);
        expect(record).toMatchObject({ status: "done", traceCount: 5, erasedTraceCount: 5 });
        expect(filedTraceCountOf(record)).toEqual(filed5);
        expect(await summariesLeft(traceIds)).toBe(0);
      }, 60_000);

      /** @scenario Marking that keeps finding fewer traces than were filed reads Failed with the difference */
      it("reads failed with filed 5 and erased 0 when the traces lose the user ID, and Retry marks them once it is back", async () => {
        const { deletePerson, settle, recordOf, retry } = compose();
        const { filing, traceIds } = await filePerson();

        const requestId = await deletePerson(filing);
        await setUserId({ traceIds, userId: "" });
        await settle();

        const failed = await recordOf(requestId);
        expect(failed).toMatchObject({ status: "failed", erasedTraceCount: 0 });
        expect(filedTraceCountOf(failed)).toEqual(filed5);
        expect(failed.timeline.at(-1)).toMatchObject({
          kind: "failed",
          owner: "marking",
          projectId: SUPPORT,
          detail: "Marking found 0 of the 5 traces filed in this project",
        });
        expect(await storage.readable(inSupport(traceIds))).toHaveLength(5);

        await setUserId({ traceIds, userId: filing.userId });
        expect((await retry(requestId)).retriedChunkCount).toBe(1);
        await settle();

        expect(await recordOf(requestId)).toMatchObject({
          status: "done",
          traceCount: 5,
          erasedTraceCount: 5,
        });
        expect(await summariesLeft(traceIds)).toBe(0);
      }, 60_000);

      /** @scenario Marking that keeps finding fewer traces than were filed reads Failed with the difference */
      it("reads failed when a page left traces out, and Retry reads the project from its start", async () => {
        const { deletePerson, settle, recordOf, faults, retry } = compose();
        const { filing, traceIds } = await filePerson();
        faults.missedOnFirstPage = 2;

        const requestId = await deletePerson(filing);
        await settle();

        const failed = await recordOf(requestId);
        expect(failed).toMatchObject({ status: "failed", traceCount: 5, erasedTraceCount: 3 });
        expect(failed.timeline.at(-1)).toMatchObject({
          detail: "Marking found 3 of the 5 traces filed in this project",
        });
        expect(await storage.readable(inSupport(traceIds))).toEqual(traceIds.slice(0, 2));

        await retry(requestId);
        await settle();

        expect(await recordOf(requestId)).toMatchObject({ status: "done", erasedTraceCount: 5 });
        expect(await summariesLeft(traceIds)).toBe(0);
      }, 60_000);

      /** @scenario Marking that keeps finding fewer traces than were filed reads Failed with the difference */
      it("counts each trace once when a Retry reads the project again while some still wait to be erased", async () => {
        const { deletePerson, settle, recordOf, faults, retry } = compose();
        const { filing, traceIds } = await filePerson();
        faults.missedOnFirstPage = 2;
        faults.storageErase = TRACE_ERASURE_CHUNK_ATTEMPTS;

        const requestId = await deletePerson(filing);
        await settle();
        expect((await recordOf(requestId)).status).toBe("failed");

        await retry(requestId);
        await settle();

        expect(await recordOf(requestId)).toMatchObject({
          status: "done",
          traceCount: 5,
          erasedTraceCount: 5,
        });
        expect(await summariesLeft(traceIds)).toBe(0);
      }, 60_000);

      /** @scenario Traces another request for the same person erased in between are not missing */
      it("finishes when an earlier request for the person erased them after this one counted", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const { filing, traceIds } = await filePerson();
        const earlier = await deletePerson(filing);
        await settle();
        expect((await recordOf(earlier)).status).toBe("done");
        expect(await summariesLeft(traceIds)).toBe(0);

        const requestId = await deletePerson(filing);
        await settle();

        const record = await recordOf(requestId);
        expect(record).toMatchObject({ status: "done", traceCount: 0, erasedTraceCount: 0 });
        expect(filedTraceCountOf(record)).toEqual(filed5);
      }, 60_000);

      /** @scenario Marking that keeps finding fewer traces than were filed reads Failed with the difference */
      it("reads failed when another person's traces in the same window are erased meanwhile", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const { filing, traceIds } = await filePerson();
        const [project] = filing.filed;
        if (!project) throw new Error("no filed project");
        const otherUserId = `Cust_${nanoid(6)}`;
        const others = Array.from({ length: 5 }, () => trace("other")).toSorted();
        await storage.seedTraces({
          projectId: SUPPORT,
          traceIds: others,
          userId: otherUserId,
          occurredAt: project.window.fromOccurredAt,
        });
        await deletePerson({ userId: otherUserId, projectIds: [SUPPORT], traceCount: 5 });
        await settle();
        expect(await summariesLeft(others)).toBe(0);

        const requestId = await deletePerson(filing);
        await setUserId({ traceIds, userId: "" });
        await settle();

        expect(await recordOf(requestId)).toMatchObject({ status: "failed", erasedTraceCount: 0 });
        expect(await storage.readable(inSupport(traceIds))).toHaveLength(5);
      }, 60_000);

      /** @scenario Marking that keeps finding fewer traces than were filed reads Failed with the difference */
      it("reads failed for two overlapping requests when the same traces lost the user ID", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const { filing, traceIds } = await filePerson();
        const lost = traceIds.slice(0, 2);

        const first = await deletePerson(filing);
        const second = await deletePerson(filing);
        await setUserId({ traceIds: lost, userId: "" });
        await settle();

        expect((await recordOf(first)).status).toBe("failed");
        expect((await recordOf(second)).status).toBe("failed");
        expect(await storage.readable(inSupport(lost))).toEqual(lost);
      }, 60_000);

      /** @scenario Traces retention erased in between are not missing */
      it("finishes when the traces left the store after filing, as retention erases them", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const { filing, traceIds } = await filePerson();
        const requestId = await deletePerson(filing);
        await ch.command({
          query:
            "DELETE FROM trace_summaries WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
          query_params: { tenantId: SUPPORT, traceIds },
        });

        await settle();

        const record = await recordOf(requestId);
        expect(record).toMatchObject({ status: "done", traceCount: 0, erasedTraceCount: 0 });
        expect(filedTraceCountOf(record)).toEqual(filed5);
      }, 60_000);
    });

    describe("given a person's erasure filed in two projects", () => {
      async function windowOf({ projectId, userId }: { projectId: string; userId: string }) {
        const [held] = await removals.countByUserId({ tenantIds: [projectId], userId });
        const fromOccurredAt = held?.firstOccurredAt ?? null;
        const toOccurredAt = held?.lastOccurredAt ?? null;
        if (!held || fromOccurredAt === null || toOccurredAt === null) {
          throw new Error(`the seeded traces in ${projectId} are not readable`);
        }
        const window = { fromOccurredAt, toOccurredAt };
        return { projectId, traceCount: held.count, window, markedForPerson: 0 };
      }
      async function fileBoth({ inSupport, inTriage }: { inSupport: number; inTriage: number }) {
        const userId = `Cust_${nanoid(6)}`;
        const support = Array.from({ length: inSupport }, () => trace("big")).toSorted();
        const triage = Array.from({ length: inTriage }, () => trace("small")).toSorted();
        await storage.seedTraces({ projectId: SUPPORT, traceIds: support, userId });
        await storage.seedTraces({ projectId: TRIAGE, traceIds: triage, userId });
        const filed = [
          await windowOf({ projectId: SUPPORT, userId }),
          await windowOf({ projectId: TRIAGE, userId }),
        ];
        const filing = {
          userId,
          projectIds: [SUPPORT, TRIAGE],
          traceCount: inSupport + inTriage,
          filed,
        };
        return { filing, support, triage };
      }
      const left = (projectId: string, traceIds: readonly string[]) =>
        storage.countRows({ table: "trace_summaries", projectId, traceIds });

      /** @scenario A project read again while another is short keeps every page counted once */
      it("counts every trace of a project with more than a page when the other's first read is empty", async () => {
        const { deletePerson, settle, recordOf, faults } = compose();
        const { filing, support, triage } = await fileBoth({ inSupport: 1_200, inTriage: 5 });
        faults.emptyFirstPageIn[TRIAGE] = 1;
        faults.laterPageIn[SUPPORT] = 2;

        const requestId = await deletePerson(filing);
        await settle();

        const record = await recordOf(requestId);
        expect(record).toMatchObject({
          status: "done",
          traceCount: 1_205,
          erasedTraceCount: 1_205,
        });
        expect(record.progress[SUPPORT]).toMatchObject({ chunkCount: 2 });
        expect(Object.keys(record.progress[SUPPORT]?.chunks ?? {}).toSorted()).toEqual(["0", "1"]);
        expect(await left(SUPPORT, support)).toBe(0);
        expect(await left(TRIAGE, triage)).toBe(0);
      }, 120_000);

      /** @scenario A project read again while another is short keeps every page counted once */
      it("keeps a finished project's count and its later trace while the other project is short", async () => {
        const { deletePerson, settle, recordOf, faults } = compose();
        const { filing, support, triage } = await fileBoth({ inSupport: 5, inTriage: 5 });
        const arrived = trace("later");
        let triageReads = 0;
        faults.emptyFirstPageIn[TRIAGE] = 3;
        faults.beforeFirstPage = async ({ tenantId }) => {
          if (tenantId !== TRIAGE || ++triageReads !== 2) return;
          await storage.seedTraces({
            projectId: SUPPORT,
            traceIds: [arrived],
            userId: filing.userId,
          });
        };

        const requestId = await deletePerson(filing);
        await settle();

        const record = await recordOf(requestId);
        expect(record).toMatchObject({ status: "done", traceCount: 10, erasedTraceCount: 10 });
        expect(record.progress[SUPPORT]?.chunks).toEqual({
          "0": expect.objectContaining({ traceCount: 5 }),
        });
        expect(await left(SUPPORT, support)).toBe(0);
        expect(await left(TRIAGE, triage)).toBe(0);
        expect(await storage.readable(inSupport([arrived]))).toEqual([arrived]);
      }, 120_000);
    });

    describe("given a finished erasure request for a person", () => {
      /** @scenario Traces that arrive later with the same user ID are kept */
      it("keeps a trace that arrives with that user ID afterwards", async () => {
        const { deletePerson, settle, recordOf } = compose();
        const userId = `Cust_${nanoid(6)}`;
        await storage.seedTraces({ projectId: SUPPORT, traceIds: [trace("before")], userId });
        const requestId = await deletePerson({ userId, projectIds: [SUPPORT], traceCount: 1 });
        await settle();
        expect((await recordOf(requestId)).status).toBe("done");

        const arrived = trace("after");
        await storage.seedTraces({ projectId: SUPPORT, traceIds: [arrived], userId });
        await settle();

        expect(await storage.readable(inSupport([arrived]))).toEqual([arrived]);
        const [found] = await removals.countByUserId({ tenantIds: [SUPPORT], userId });
        expect(found?.count).toBe(1);
      });
    });
  },
);

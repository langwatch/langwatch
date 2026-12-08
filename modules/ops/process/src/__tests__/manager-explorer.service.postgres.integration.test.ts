/**
 * @vitest-environment node
 * Spec: specs/ops/process-manager-visibility.feature
 * Spec: specs/ops/dead-letter-recovery.feature
 */
import { randomUUID } from "node:crypto";

import type {
  AuditLogApi,
  AuditLogHistoryEntry,
  AuditLogExportEntry,
  AuditLogTargetEntry,
  RecordAuditLogCommand,
  RecordedAuditLogEntry,
} from "@langwatch/audit-log-contract";
import { PrismaProcessAdmin, PrismaProcessStore } from "@langwatch/eventing/server";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { raceOnOneRow } from "@langwatch/test-harness/row-lock-race";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OpsEventingIntrospection } from "../app/ops.app.ts";
import type {
  DeadMessageDiscard,
  DeadMessageRedrive,
} from "../repositories/process-ops.repository.ts";
import { ManagerExplorerService } from "../services/manager-explorer.service.ts";
import { ProcessAuditService } from "../services/process-audit.service.ts";

/** The audit log this suite records on: the same rows, written straight to Postgres. */
class PrismaAuditLogTestSink implements AuditLogApi {
  static create(prisma: PrismaClient): PrismaAuditLogTestSink {
    return new PrismaAuditLogTestSink(prisma);
  }

  private constructor(private readonly prisma: PrismaClient) {}

  async record(command: RecordAuditLogCommand): Promise<RecordedAuditLogEntry> {
    await this.write(command);
    return { id: "audit", occurredAt: 0 };
  }

  async hasRecordedSince(): Promise<boolean> {
    return false;
  }

  private async write(command: RecordAuditLogCommand): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        ...command,
        args: command.args ?? undefined,
        metadata: command.metadata ?? undefined,
        before: command.before ?? undefined,
        after: command.after ?? undefined,
      },
    });
  }

  async listEntityHistory(): Promise<AuditLogHistoryEntry[]> {
    return [];
  }

  async findByTargetKind(): Promise<AuditLogTargetEntry[]> {
    return [];
  }

  async findForOrganization(): Promise<AuditLogExportEntry[]> {
    return [];
  }
}

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

class NoopIntrospection implements OpsEventingIntrospection {
  projections() {
    return [];
  }
  processManagers() {
    return [];
  }
  dejaViewProjections() {
    return [];
  }
}

describe.skipIf(!DB_URL)("process ops against a real Postgres", () => {
  let connection: PrismaConnection;
  let prisma: PrismaClient;

  const ns = `opstest.${randomUUID().slice(0, 8)}`;
  const PROJECT = "project_opstest";
  const NOW = Date.now();

  let fleet: PrismaProcessAdmin;
  let service: ManagerExplorerService;
  let store: PrismaProcessStore;

  const ACTOR = `user_opstest_${randomUUID().slice(0, 6)}`;

  beforeAll(() => {
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:ops:test:manager-explorer"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
    prisma = connection.client as PrismaClient;

    fleet = PrismaProcessAdmin.create({ database: prisma });
    store = PrismaProcessStore.create({ database: prisma });
    service = ManagerExplorerService.create({
      store,
      fleet,
      audit: ProcessAuditService.create({
        auditLog: PrismaAuditLogTestSink.create(prisma),
      }),
      introspection: new NoopIntrospection(),
    });
  });

  async function seedInstance(params: { processKey: string; nextWakeAt: Date | null }) {
    await prisma.processManagerInstance.create({
      data: {
        processName: ns,
        projectId: PROJECT,
        processKey: params.processKey,
        tenantId: PROJECT,
        state: { phase: "waiting" },
        revision: 1,
        nextWakeAt: params.nextWakeAt,
        updatedAt: new Date(NOW),
      },
    });
  }

  async function seedMessage(params: {
    processKey: string;
    messageKey: string;
    status: "pending" | "dead" | "dispatched";
    nextAttemptAt: Date;
    leasedUntil?: Date | null;
    leaseToken?: string | null;
  }) {
    const row = await prisma.processManagerOutbox.create({
      data: {
        processName: ns,
        projectId: PROJECT,
        processKey: params.processKey,
        tenantId: PROJECT,
        messageKey: params.messageKey,
        intentType: "opstest.intent",
        payload: { messageKey: params.messageKey },
        traceCarrier: {
          traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        },
        status: params.status,
        nextAttemptAt: params.nextAttemptAt,
        leasedUntil: params.leasedUntil ?? null,
        leaseToken: params.leaseToken ?? null,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
    });
    return row.id;
  }

  /**
   * The dead-letter block seeds under its own names.
   */
  const nsDead = `${ns}.dl`;
  const nsDeadB = `${nsDead}.b`;

  /** Repeating-pattern trace id, not a credential: a realistic one is
   *  high-entropy enough for the secret scanner to read it as a generic API
   *  key. */
  const DEAD_TRACE_ID = "00000000000000000000000000000abc";

  async function seedDeadMessage(params: {
    processName: string;
    processKey: string;
    messageKey: string;
    retiredAt: Date;
  }) {
    const row = await prisma.processManagerOutbox.create({
      data: {
        processName: params.processName,
        projectId: PROJECT,
        processKey: params.processKey,
        tenantId: PROJECT,
        messageKey: params.messageKey,
        intentType: "opstest.intent",
        payload: { messageKey: params.messageKey },
        traceCarrier: {
          traceparent: `00-${DEAD_TRACE_ID}-0000000000000abc-01`,
        },
        status: "dead",
        attempts: 8,
        nextAttemptAt: new Date(NOW),
        createdAt: new Date(NOW - 60_000),
        updatedAt: params.retiredAt,
      },
    });
    return row.id;
  }

  /** This block's rows only, narrowed on `nsDead`, not on `ns`, for the
   *  reason given above. */
  function ours<T extends { processName: string }>(rows: T[]): T[] {
    return rows.filter((row) => row.processName.startsWith(nsDead));
  }

  afterAll(async () => {
    await prisma.processManagerOutbox.deleteMany({
      where: { processName: { startsWith: ns }, projectId: PROJECT },
    });
    await prisma.processManagerInstance.deleteMany({
      where: { processName: ns, projectId: PROJECT },
    });
    await prisma.auditLog.deleteMany({
      where: { targetKind: "process_instance", targetId: { startsWith: ns } },
    });
    await prisma.$disconnect();
  });

  describe("given instances and outbox messages in every trouble state", () => {
    it("counts them per process name, each in its own bucket", async () => {
      await seedInstance({
        processKey: "stuck",
        nextWakeAt: new Date(NOW - 2 * 60 * 1000),
      });
      await seedInstance({
        processKey: "healthy",
        nextWakeAt: new Date(NOW + 60 * 60 * 1000),
      });
      await seedMessage({
        processKey: "healthy",
        messageKey: "fresh",
        status: "pending",
        nextAttemptAt: new Date(NOW + 5_000),
      });
      await seedMessage({
        processKey: "stuck",
        messageKey: "lapsed",
        status: "pending",
        nextAttemptAt: new Date(NOW - 60 * 1000),
        leasedUntil: new Date(NOW - 30 * 1000),
        leaseToken: `lease_${randomUUID().slice(0, 6)}`,
      });
      await seedMessage({
        processKey: "stuck",
        messageKey: "overdue",
        status: "pending",
        nextAttemptAt: new Date(NOW - 6 * 60 * 1000),
      });
      await seedMessage({
        processKey: "stuck",
        messageKey: "dead-1",
        status: "dead",
        nextAttemptAt: new Date(NOW - 60 * 1000),
      });
      await seedMessage({
        processKey: "stuck",
        messageKey: "dead-2",
        status: "dead",
        nextAttemptAt: new Date(NOW - 60 * 1000),
      });

      const counts = await fleet.countByProcessName({
        now: NOW,
        overdueWakeMs: 60 * 1000,
        overduePendingMs: 5 * 60 * 1000,
      });
      const row = counts.find((c) => c.processName === ns);
      expect(row).toMatchObject({
        instances: 2,
        overdueWakes: 1,
        pendingMessages: 3,
        overduePending: 1,
        lapsedLeases: 1,
        deadMessages: 2,
      });
    });

    it("lists instances with their per-row outbox trouble, searchably", async () => {
      const all = await fleet.listInstances({
        processName: ns,
        page: 1,
        pageSize: 10,
      });
      expect(all.total).toBe(2);
      const stuck = all.instances.find((i) => i.processKey === "stuck");
      expect(stuck?.deadMessages).toBe(2);
      expect(stuck?.pendingMessages).toBe(2);

      const searched = await fleet.listInstances({
        processName: ns,
        page: 1,
        pageSize: 10,
        search: "HEALTH",
      });
      expect(searched.total).toBe(1);
      expect(searched.instances[0]?.processKey).toBe("healthy");
    });

    it("serves the outbox page with the trace id parsed from the carrier", async () => {
      const outbox = await fleet.listOutboxMessages({
        ref: { processName: ns, projectId: PROJECT, processKey: "stuck" },
        page: 1,
        pageSize: 10,
      });
      expect(outbox.total).toBe(4);
      expect(outbox.messages[0]?.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    });
  });

  describe("when the operator triggers wake now", () => {
    /** @scenario "An operator wakes a stuck process now" */
    it("sets the wake to now and lands in the audit trail with the previous wake", async () => {
      const before = await prisma.processManagerInstance.findUniqueOrThrow({
        where: {
          projectId: PROJECT,
          processName_projectId_processKey: {
            processName: ns,
            projectId: PROJECT,
            processKey: "healthy",
          },
        },
      });

      const result = await service.wakeNow({
        ref: { processName: ns, projectId: PROJECT, processKey: "healthy" },
        actorUserId: ACTOR,
      });
      expect(result.woke).toBe(true);

      const after = await prisma.processManagerInstance.findUniqueOrThrow({
        where: {
          projectId: PROJECT,
          processName_projectId_processKey: {
            processName: ns,
            projectId: PROJECT,
            processKey: "healthy",
          },
        },
      });
      expect(after.nextWakeAt!.getTime()).toBeLessThanOrEqual(Date.now());

      const audit = await prisma.auditLog.findFirst({
        where: { action: "process_wake_now", userId: ACTOR },
      });
      expect(audit?.targetId).toBe(`${ns}/${PROJECT}/healthy`);
      expect(audit?.metadata).toMatchObject({
        previousWakeAt: before.nextWakeAt!.getTime(),
      });
    });
  });

  describe("when the operator redrives a dead message", () => {
    /** @scenario "A dead message is redriven, once" */
    it("returns it to pending due now with a fresh budget, audits it, and a second redrive is a no-op", async () => {
      const dead = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { processName: ns, projectId: PROJECT, messageKey: "dead-1" },
      });

      const ref = { processName: ns, projectId: PROJECT, processKey: "stuck" };
      const first = await service.redriveDeadMessage({
        ref,
        messageId: dead.id,
        actorUserId: ACTOR,
      });
      expect(first.redriven).toBe(true);

      const after = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id: dead.id, projectId: PROJECT },
      });
      expect(after.status).toBe("pending");
      expect(after.attempts).toBe(0);
      expect(after.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());

      const second = await service.redriveDeadMessage({
        ref,
        messageId: dead.id,
        actorUserId: ACTOR,
      });
      expect(second.redriven).toBe(false);

      const auditRows = await prisma.auditLog.findMany({
        where: { action: "process_redrive_dead_message", userId: ACTOR },
      });
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]?.metadata).toMatchObject({ messageKey: "dead-1" });
    });
  });

  describe("when two operators redrive and discard one dead message at the same moment", () => {
    /** @scenario "A redrive and a discard on one dead message: only the first lands" */
    it("applies the redrive and refuses the discard, which waited on the row", async () => {
      const id = await seedMessage({
        processKey: "stuck-both",
        messageKey: "dead-both",
        status: "dead",
        nextAttemptAt: new Date(NOW - 1_000),
      });
      const ref = { processName: ns, projectId: PROJECT, processKey: "stuck-both" };

      const acts = await raceOnOneRow<DeadMessageRedrive | DeadMessageDiscard>({
        prisma,
        table: "ProcessManagerOutbox",
        first: (tx) =>
          PrismaProcessAdmin.create({ database: tx }).redriveDeadMessage({
            ref,
            messageId: id,
            now: NOW,
          }),
        second: (tx) =>
          PrismaProcessAdmin.create({ database: tx }).discardDeadMessage({
            ref,
            messageId: id,
            now: NOW,
          }),
      });

      expect(acts.first).toEqual({ kind: "redriven", messageKey: "dead-both" });
      expect(acts.second).toEqual({ kind: "not_dead" });
      const row = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id, projectId: PROJECT },
      });
      expect(row.status).toBe("pending");
    });
  });

  describe("when the operator releases a lapsed lease", () => {
    /** @scenario "An operator releases a lapsed lease knowingly" */
    it("frees only the lapsed lease — a live one stays under its delivery", async () => {
      const ref = { processName: ns, projectId: PROJECT, processKey: "stuck" };
      const lapsed = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { processName: ns, projectId: PROJECT, messageKey: "lapsed" },
      });
      const released = await service.releaseLapsedLease({
        ref,
        messageId: lapsed.id,
        actorUserId: ACTOR,
      });
      expect(released.released).toBe(true);

      const after = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id: lapsed.id, projectId: PROJECT },
      });
      expect(after.leaseToken).toBeNull();
      expect(after.leasedUntil).toBeNull();
      expect(after.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());

      const liveId = await seedMessage({
        processKey: "stuck",
        messageKey: "live-lease",
        status: "pending",
        nextAttemptAt: new Date(NOW - 60 * 1000),
        leasedUntil: new Date(Date.now() + 60 * 1000),
        leaseToken: `lease_${randomUUID().slice(0, 6)}`,
      });
      const refused = await service.releaseLapsedLease({
        ref,
        messageId: liveId,
        actorUserId: ACTOR,
      });
      expect(refused.released).toBe(false);
      const live = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id: liveId, projectId: PROJECT },
      });
      expect(live.leaseToken).not.toBeNull();
    });
  });

  describe("when a lapsed message is leased again while the operator releases it", () => {
    /** @scenario "A lease renewed while an operator releases it stays with its delivery" */
    it("refuses the release, which waited on the new lease", async () => {
      const id = await seedMessage({
        processKey: "stuck-release",
        messageKey: "lapsed-renewed",
        status: "pending",
        nextAttemptAt: new Date(NOW - 60_000),
        leasedUntil: new Date(NOW - 1_000),
        leaseToken: `lease_${randomUUID()}`,
      });
      const leaseToken = `lease_${randomUUID()}`;

      const { second } = await raceOnOneRow<unknown>({
        prisma,
        table: "ProcessManagerOutbox",
        first: (tx) =>
          tx.processManagerOutbox.updateMany({
            where: { id, projectId: PROJECT },
            data: { leaseToken, leasedUntil: new Date(NOW + 60_000) },
          }),
        second: (tx) =>
          PrismaProcessAdmin.create({ database: tx }).releaseLapsedLease({
            ref: { processName: ns, projectId: PROJECT, processKey: "stuck-release" },
            messageId: id,
            now: NOW,
          }),
      });

      expect(second).toEqual({ kind: "not_lapsed" });
      const row = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id, projectId: PROJECT },
      });
      expect(row.leaseToken).toBe(leaseToken);
    });
  });

  describe("given dead messages spread across process names", () => {
    const seeded = { oldest: "", middle: "", newest: "", other: "" };

    async function seedAll() {
      if (seeded.newest) return;
      seeded.oldest = await seedDeadMessage({
        processName: nsDead,
        processKey: "dl-1",
        messageKey: "dead-oldest",
        retiredAt: new Date(NOW - 3 * 60_000),
      });
      seeded.middle = await seedDeadMessage({
        processName: nsDead,
        processKey: "dl-2",
        messageKey: "dead-middle",
        retiredAt: new Date(NOW - 2 * 60_000),
      });
      seeded.newest = await seedDeadMessage({
        processName: nsDead,
        processKey: "dl-3",
        messageKey: "dead-newest",
        retiredAt: new Date(NOW - 60_000),
      });
      seeded.other = await seedDeadMessage({
        processName: nsDeadB,
        processKey: "dl-other",
        messageKey: "dead-other",
        retiredAt: new Date(NOW - 90_000),
      });
    }

    /** @scenario Dead messages are listed across the whole fleet */
    it("returns every process name's dead messages, with the ref to act on", async () => {
      await seedAll();

      const { messages } = await service.getDeadLetters({
        page: 1,
        pageSize: 100,
      });
      const mine = ours(messages);

      expect(mine.map((m) => m.messageKey).toSorted()).toEqual([
        "dead-middle",
        "dead-newest",
        "dead-oldest",
        "dead-other",
      ]);
      const other = mine.find((m) => m.messageKey === "dead-other")!;
      expect(other.processName).toBe(nsDeadB);
      expect(other.projectId).toBe(PROJECT);
      expect(other.processKey).toBe("dl-other");
      expect(other.traceId).toBe(DEAD_TRACE_ID);
    });

    /** @scenario The newest failure is at the top */
    it("orders by retirement, newest first", async () => {
      await seedAll();

      const { messages } = await service.getDeadLetters({
        page: 1,
        pageSize: 100,
      });

      expect(ours(messages).map((m) => m.messageKey)).toEqual([
        "dead-newest",
        "dead-other",
        "dead-middle",
        "dead-oldest",
      ]);
    });

    /** @scenario Dead letters can be narrowed to one process */
    it("returns only the named process when one is given", async () => {
      await seedAll();

      const { messages, total } = await service.getDeadLetters({
        processName: nsDeadB,
        page: 1,
        pageSize: 100,
      });

      expect(total).toBe(1);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.messageKey).toBe("dead-other");
    });

    /** @scenario The fleet's dead totals are summarized per process */
    it("counts each process name and its oldest retirement", async () => {
      await seedAll();

      const counts = ours(await service.getDeadLetterCounts());
      const mine = counts.find((c) => c.processName === nsDead);
      const other = counts.find((c) => c.processName === nsDeadB);

      expect(mine?.count).toBe(3);
      expect(other?.count).toBe(1);
      expect(mine?.oldestUpdatedAt).toBe(NOW - 3 * 60_000);
      expect(counts.indexOf(mine!)).toBeLessThan(counts.indexOf(other!));
    });

    /** @scenario A dead message can be redriven from the list */
    it("redrives a message found without opening its instance", async () => {
      await seedAll();
      const nsRedrive = `${ns}.redrive`;
      const redriveId = await seedDeadMessage({
        processName: nsRedrive,
        processKey: "dl-redrive",
        messageKey: "dead-redrive",
        retiredAt: new Date(NOW - 30_000),
      });

      const { messages } = await service.getDeadLetters({
        processName: nsRedrive,
        page: 1,
        pageSize: 10,
      });
      expect(messages.map((m) => m.id)).toEqual([redriveId]);
      const target = messages[0]!;

      const result = await service.redriveDeadMessage({
        ref: {
          processName: target.processName,
          projectId: target.projectId,
          processKey: target.processKey,
        },
        messageId: target.id,
        actorUserId: ACTOR,
      });

      expect(result.redriven).toBe(true);
      const row = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id: target.id, projectId: PROJECT },
      });
      expect(row.status).toBe("pending");
      expect(row.attempts).toBe(0);
    });
  });

  // ── Dead-letter recovery (specs/ops/dead-letter-recovery.feature) ────────

  describe("when the operator discards and bulk-recovers dead letters", () => {
    /** @scenario Discarding a dead message marks it and keeps it */
    it("marks the row discarded, keeps it, audits it, and the dispatcher never leases it", async () => {
      const nsDiscard = `${ns}.discard.one`;
      const id = await seedDeadMessage({
        processName: nsDiscard,
        processKey: "dl-discard",
        messageKey: "dead-discard",
        retiredAt: new Date(NOW - 30_000),
      });

      const result = await service.discardDeadMessage({
        ref: {
          processName: nsDiscard,
          projectId: PROJECT,
          processKey: "dl-discard",
        },
        messageId: id,
        actorUserId: ACTOR,
      });
      expect(result.discarded).toBe(true);

      const row = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id, projectId: PROJECT },
      });
      expect(row.status).toBe("discarded");

      const leased = await store.leaseDueMessages({
        now: NOW + 60 * 60_000,
        limit: 100,
        leaseDurationMs: 1000,
        processNames: [nsDiscard],
      });
      expect(leased).toEqual([]);

      const audit = await prisma.auditLog.findFirst({
        where: {
          action: "process_discard_dead_message",
          targetId: { startsWith: nsDiscard },
        },
      });
      expect(audit?.userId).toBe(ACTOR);
      expect(audit?.metadata).toMatchObject({ messageKey: "dead-discard" });
    });

    /** @scenario Only a dead message can be discarded */
    it("leaves a pending message unchanged and reports it was not dead", async () => {
      const nsGuard = `${ns}.discard.guard`;
      const row = await prisma.processManagerOutbox.create({
        data: {
          processName: nsGuard,
          projectId: PROJECT,
          processKey: "dl-guard",
          tenantId: PROJECT,
          messageKey: "pending-guard",
          intentType: "opstest.intent",
          payload: {},
          traceCarrier: {},
          status: "pending",
          nextAttemptAt: new Date(NOW),
          createdAt: new Date(NOW),
          updatedAt: new Date(NOW),
        },
      });

      const result = await service.discardDeadMessage({
        ref: {
          processName: nsGuard,
          projectId: PROJECT,
          processKey: "dl-guard",
        },
        messageId: row.id,
        actorUserId: ACTOR,
      });
      expect(result.discarded).toBe(false);

      const after = await prisma.processManagerOutbox.findFirstOrThrow({
        where: { id: row.id, projectId: PROJECT },
      });
      expect(after.status).toBe("pending");
    });

    /** @scenario Discarded messages leave the dead-letter count */
    it("drops discarded rows from the listing and the counts", async () => {
      const nsCount = `${ns}.discard.count`;
      const keepId = await seedDeadMessage({
        processName: nsCount,
        processKey: "dl-count",
        messageKey: "dead-count-keep",
        retiredAt: new Date(NOW - 20_000),
      });
      const dropId = await seedDeadMessage({
        processName: nsCount,
        processKey: "dl-count",
        messageKey: "dead-count-drop",
        retiredAt: new Date(NOW - 10_000),
      });

      await service.discardDeadMessage({
        ref: {
          processName: nsCount,
          projectId: PROJECT,
          processKey: "dl-count",
        },
        messageId: dropId,
        actorUserId: ACTOR,
      });

      const { messages, byProcess } = await service.getDeadLetters({
        processName: nsCount,
        page: 1,
        pageSize: 10,
      });
      expect(messages.map((m) => m.id)).toEqual([keepId]);
      expect(byProcess.find((row) => row.processName === nsCount)?.count).toBe(1);
    });

    /** @scenario Every dead letter shown can be redriven in one act */
    it("redrives one process name's dead letters and leaves the others dead", async () => {
      const nsBulkA = `${ns}.bulk.redrive.a`;
      const nsBulkB = `${ns}.bulk.redrive.b`;
      const a1 = await seedDeadMessage({
        processName: nsBulkA,
        processKey: "dl-bulk-a",
        messageKey: "bulk-a-1",
        retiredAt: new Date(NOW - 20_000),
      });
      const a2 = await seedDeadMessage({
        processName: nsBulkA,
        processKey: "dl-bulk-a2",
        messageKey: "bulk-a-2",
        retiredAt: new Date(NOW - 10_000),
      });
      const b1 = await seedDeadMessage({
        processName: nsBulkB,
        processKey: "dl-bulk-b",
        messageKey: "bulk-b-1",
        retiredAt: new Date(NOW - 15_000),
      });

      const redrivenAtStart = Date.now();
      const result = await service.redriveDeadLetters({
        processName: nsBulkA,
        actorUserId: ACTOR,
      });
      const redrivenAtEnd = Date.now();
      expect(result.redriven).toBe(2);

      const rows = await prisma.processManagerOutbox.findMany({
        where: { id: { in: [a1, a2, b1] }, projectId: PROJECT },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(a1)?.status).toBe("pending");
      expect(byId.get(a1)?.attempts).toBe(0);
      expect(byId.get(a2)?.status).toBe("pending");
      expect(byId.get(b1)?.status).toBe("dead");

      const audit = await prisma.auditLog.findFirst({
        where: {
          action: "process_redrive_dead_letters",
          targetId: "fleet",
          metadata: { equals: { redriven: 2, scope: nsBulkA } },
        },
      });
      expect(audit?.projectId).toBeNull();
      expect(audit?.metadata).toMatchObject({ redriven: 2, scope: nsBulkA });

      const redriven = await prisma.processManagerOutbox.findMany({
        where: { id: { in: [a1, a2] }, projectId: PROJECT },
        select: { nextAttemptAt: true },
      });
      const dueTimes = redriven.map((row) => row.nextAttemptAt.getTime());
      for (const due of dueTimes) {
        expect(due).toBeGreaterThanOrEqual(redrivenAtStart);
        expect(due).toBeLessThanOrEqual(redrivenAtEnd + 60_000);
      }
    });

    /** @scenario Every dead letter shown can be discarded in one act */
    it("discards one process name's dead letters and leaves the others dead", async () => {
      const nsBulkA = `${ns}.bulk.discard.a`;
      const nsBulkB = `${ns}.bulk.discard.b`;
      const a1 = await seedDeadMessage({
        processName: nsBulkA,
        processKey: "dl-bulkd-a",
        messageKey: "bulkd-a-1",
        retiredAt: new Date(NOW - 20_000),
      });
      const b1 = await seedDeadMessage({
        processName: nsBulkB,
        processKey: "dl-bulkd-b",
        messageKey: "bulkd-b-1",
        retiredAt: new Date(NOW - 15_000),
      });

      const result = await service.discardDeadLetters({
        processName: nsBulkA,
        actorUserId: ACTOR,
      });
      expect(result.discarded).toBe(1);

      const rows = await prisma.processManagerOutbox.findMany({
        where: { id: { in: [a1, b1] }, projectId: PROJECT },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(a1)?.status).toBe("discarded");
      expect(byId.get(b1)?.status).toBe("dead");

      const audit = await prisma.auditLog.findFirst({
        where: {
          action: "process_discard_dead_letters",
          targetId: "fleet",
          metadata: { equals: { discarded: 1, scope: nsBulkA } },
        },
      });
      expect(audit?.projectId).toBeNull();
      expect(audit?.metadata).toMatchObject({ discarded: 1, scope: nsBulkA });
    });

    /** @scenario Each failed delivery records why it failed */
    it("stores one entry per failed attempt, oldest first, with the killer marked", async () => {
      const nsAttempts = `${ns}.attempts`;
      const id = await seedDeadMessage({
        processName: nsAttempts,
        processKey: "dl-attempts",
        messageKey: "dead-attempts",
        retiredAt: new Date(NOW - 5_000),
      });
      const identity = {
        processName: nsAttempts,
        projectId: PROJECT,
        messageKey: "dead-attempts",
      };

      await store.recordFailedAttempt({
        identity,
        attempt: {
          attempt: 1,
          occurredAt: NOW - 10_000,
          outcome: "retry_scheduled",
          errorType: "DispatchError",
          errorMessage: "receiver returned 503",
          retryAfterMs: 90_000,
        },
      });
      await store.recordFailedAttempt({
        identity,
        attempt: {
          attempt: 2,
          occurredAt: NOW - 5_000,
          outcome: "dead",
          errorType: "DispatchError",
          errorMessage: "receiver returned 410",
        },
      });

      const attempts = await service.getOutboxAttempts({
        outboxId: id,
        projectId: PROJECT,
      });
      expect(attempts.map((a) => a.attempt)).toEqual([1, 2]);
      expect(attempts[0]?.outcome).toBe("retry_scheduled");
      expect(attempts[0]?.errorMessage).toBe("receiver returned 503");
      expect(attempts[0]?.retryAfterMs).toBe(90_000);
      expect(attempts[1]?.outcome).toBe("dead");
    });

    /** @scenario Discarded messages age out on the dead-letter window */
    it("reaps discarded rows on the dead-letter retention window", async () => {
      const nsSweep = `${ns}.sweep.discarded`;
      const staleId = await seedDeadMessage({
        processName: nsSweep,
        processKey: "dl-sweep",
        messageKey: "discard-stale",
        retiredAt: new Date(NOW - 60_000),
      });
      const freshId = await seedDeadMessage({
        processName: nsSweep,
        processKey: "dl-sweep",
        messageKey: "discard-fresh",
        retiredAt: new Date(NOW - 60_000),
      });
      for (const id of [staleId, freshId]) {
        const { discarded } = await service.discardDeadMessage({
          ref: {
            processName: nsSweep,
            projectId: PROJECT,
            processKey: "dl-sweep",
          },
          messageId: id,
          actorUserId: ACTOR,
        });
        expect(discarded).toBe(true);
      }
      await prisma.processManagerOutbox.updateMany({
        where: { id: staleId, projectId: PROJECT },
        data: { updatedAt: new Date(NOW - 40 * 24 * 60 * 60 * 1000) },
      });

      await store.deleteDeadOutboxBatch({
        before: NOW - 30 * 24 * 60 * 60 * 1000,
        limit: 100,
      });

      const survivors = await prisma.processManagerOutbox.findMany({
        where: { id: { in: [staleId, freshId] }, projectId: PROJECT },
        select: { id: true },
      });
      expect(survivors.map((row) => row.id)).toEqual([freshId]);
    });

    /** @scenario A redriven message keeps the history of both its lives */
    it("orders a redriven message's attempts by when they happened, not by number", async () => {
      const nsLives = `${ns}.lives`;
      const id = await seedDeadMessage({
        processName: nsLives,
        processKey: "dl-lives",
        messageKey: "dead-lives",
        retiredAt: new Date(NOW - 5_000),
      });
      const identity = {
        processName: nsLives,
        projectId: PROJECT,
        messageKey: "dead-lives",
      };

      await store.recordFailedAttempt({
        identity,
        attempt: {
          attempt: 1,
          occurredAt: NOW - 30_000,
          outcome: "dead",
          errorType: "DispatchError",
          errorMessage: "first life",
        },
      });
      await store.recordFailedAttempt({
        identity,
        attempt: {
          attempt: 1,
          occurredAt: NOW - 10_000,
          outcome: "dead",
          errorType: "DispatchError",
          errorMessage: "second life",
        },
      });

      const attempts = await service.getOutboxAttempts({
        outboxId: id,
        projectId: PROJECT,
      });
      expect(attempts.map((a) => a.errorMessage)).toEqual(["first life", "second life"]);
      expect(new Set(attempts.map((a) => a.id)).size).toBe(2);
      expect(new Set(attempts.map((a) => a.attempt)).size).toBe(1);
    });

    /** @scenario Attempt history dies with its message */
    it("cascades attempt rows when the message row is deleted", async () => {
      const nsCascade = `${ns}.cascade`;
      const id = await seedDeadMessage({
        processName: nsCascade,
        processKey: "dl-cascade",
        messageKey: "dead-cascade",
        retiredAt: new Date(NOW - 5_000),
      });
      await store.recordFailedAttempt({
        identity: {
          processName: nsCascade,
          projectId: PROJECT,
          messageKey: "dead-cascade",
        },
        attempt: {
          attempt: 1,
          occurredAt: NOW - 5_000,
          outcome: "dead",
          errorType: "DispatchError",
          errorMessage: "receiver returned 410",
        },
      });

      await prisma.processManagerOutbox.deleteMany({
        where: { id, projectId: PROJECT },
      });
      const orphaned = await prisma.processManagerOutboxAttempt.findMany({
        where: { outboxId: id, projectId: PROJECT },
      });
      expect(orphaned).toEqual([]);
    });
  });
});

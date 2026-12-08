import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import type { ProcessRef } from "../../../process-manager/processManager.types.ts";
import type { EventingProcessPersistenceDatabase } from "../../process-persistence.database.ts";
import type {
  DeadLetterCount,
  DeadMessageDiscard,
  DeadMessageRedrive,
  DeadOutboxMessageView,
  LapsedLeaseRelease,
  OutboxAttemptView,
  ProcessInstanceRow,
  ProcessNameCounts,
  ProcessOutboxMessageView,
  ProcessWakeRow,
} from "./process-admin.types.ts";

type ProcessAdminPrisma = PrismaClient | Prisma.TransactionClient;

/** A client or a transaction client over the process tables; a transaction lacks `$transaction`. */
function isProcessAdminPrisma(
  database: EventingProcessPersistenceDatabase,
): database is ProcessAdminPrisma {
  const hasFunction = (name: string): boolean => typeof Reflect.get(database, name) === "function";
  return (
    hasFunction("$executeRaw") &&
    hasFunction("$queryRaw") &&
    typeof Reflect.get(database, "processManagerOutbox") === "object"
  );
}

/** `00-<32 hex trace id>-<16 hex span id>-<flags>` per W3C traceparent. */
const TRACEPARENT_RE = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;

function extractTraceIdFromCarrier(carrier: unknown): string | null {
  if (!carrier || typeof carrier !== "object") return null;
  const traceparent = (carrier as Record<string, unknown>).traceparent;
  if (typeof traceparent !== "string") return null;
  return TRACEPARENT_RE.exec(traceparent)?.[1] ?? null;
}

/**
 * How many dead letters one bulk act moves.
 */
const BULK_RECOVERY_LIMIT = 5_000;

/** How many attempt entries one message's history returns. */
const ATTEMPT_HISTORY_LIMIT = 200;

/** Escape LIKE wildcards so a search term matches literally. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * The operator's inspection and acts over the process-manager tables (ARCHITECTURE.md §7, ET-1):
 * fleet counts, instances, outbox and dead letters, redrive, discard and lease release.
 * Spec: packages/eventing/specs/event-table-surfaces.feature.
 */
export class PrismaProcessAdmin {
  /** A transaction client is accepted so a race test can hold one write open on the row. */
  static create(options: { database: EventingProcessPersistenceDatabase }): PrismaProcessAdmin {
    if (!isProcessAdminPrisma(options.database)) {
      throw new Error("PrismaProcessAdmin requires a generated Prisma client or transaction.");
    }
    return new PrismaProcessAdmin(options.database);
  }

  private constructor(private readonly prisma: ProcessAdminPrisma) {}

  async countByProcessName(params: {
    now: number;
    overdueWakeMs: number;
    overduePendingMs: number;
  }): Promise<ProcessNameCounts[]> {
    const now = new Date(params.now);
    const overdueWakeBefore = new Date(params.now - params.overdueWakeMs);
    const overduePendingBefore = new Date(params.now - params.overduePendingMs);

    const [instances, outbox] = await Promise.all([
      this.prisma.$queryRaw<
        { processName: string; instances: number; overdueWakes: number }[]
      >(Prisma.sql`
        ${skipTenantCheck({
          // Cross-tenant ops fleet counts; the surface is operator-gated.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT "processName",
               COUNT(*)::int AS "instances",
               COUNT(*) FILTER (WHERE "nextWakeAt" < ${overdueWakeBefore})::int AS "overdueWakes"
        FROM "ProcessManagerInstance"
        GROUP BY "processName"
      `),
      this.prisma.$queryRaw<
        {
          processName: string;
          pendingMessages: number;
          overduePending: number;
          lapsedLeases: number;
          deadMessages: number;
        }[]
      >(Prisma.sql`
        ${skipTenantCheck({
          // Cross-tenant ops fleet counts; the surface is operator-gated.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT "processName",
               COUNT(*) FILTER (WHERE "status" = 'pending')::int AS "pendingMessages",
               COUNT(*) FILTER (
                 WHERE "status" = 'pending'
                   AND "nextAttemptAt" < ${overduePendingBefore}
                   AND ("leasedUntil" IS NULL OR "leasedUntil" < ${now})
               )::int AS "overduePending",
               COUNT(*) FILTER (
                 WHERE "status" = 'pending' AND "leasedUntil" < ${now}
               )::int AS "lapsedLeases",
               COUNT(*) FILTER (WHERE "status" = 'dead')::int AS "deadMessages"
        FROM "ProcessManagerOutbox"
        WHERE "status" IN ('pending', 'dead')
        GROUP BY "processName"
      `),
    ]);

    const byName = new Map<string, ProcessNameCounts>();
    const row = (name: string) => {
      const existing = byName.get(name);
      if (existing) return existing;
      const fresh: ProcessNameCounts = {
        processName: name,
        instances: 0,
        overdueWakes: 0,
        pendingMessages: 0,
        overduePending: 0,
        lapsedLeases: 0,
        deadMessages: 0,
      };
      byName.set(name, fresh);
      return fresh;
    };

    for (const r of instances) {
      Object.assign(row(r.processName), {
        instances: r.instances,
        overdueWakes: r.overdueWakes,
      });
    }
    for (const r of outbox) {
      Object.assign(row(r.processName), {
        pendingMessages: r.pendingMessages,
        overduePending: r.overduePending,
        lapsedLeases: r.lapsedLeases,
        deadMessages: r.deadMessages,
      });
    }
    return Array.from(byName.values());
  }

  async listInstances(params: {
    /** Omit to list instances across EVERY process manager. */
    processName?: string;
    page: number;
    pageSize: number;
    search?: string;
  }): Promise<{ instances: ProcessInstanceRow[]; total: number }> {
    const search = params.search?.trim();
    const searchFilter = search
      ? Prisma.sql`AND "processKey" ILIKE ${`%${escapeLike(search)}%`}`
      : Prisma.empty;
    const nameFilter = params.processName
      ? Prisma.sql`AND "processName" = ${params.processName}`
      : Prisma.empty;

    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<
        {
          processName: string;
          projectId: string;
          processKey: string;
          tenantId: string;
          revision: number;
          nextWakeAt: Date | null;
          updatedAt: Date;
        }[]
      >(Prisma.sql`
        ${skipTenantCheck({
          // Cross-tenant ops listing; rows carry their project identity.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT "processName", "projectId", "processKey", "tenantId",
               "revision", "nextWakeAt", "updatedAt"
        FROM "ProcessManagerInstance"
        WHERE 1 = 1
        ${nameFilter}
        ${searchFilter}
        ORDER BY "updatedAt" DESC
        LIMIT ${params.pageSize}
        OFFSET ${(params.page - 1) * params.pageSize}
      `),
      this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
        ${skipTenantCheck({
          // Cross-tenant ops listing; rows carry their project identity.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT COUNT(*)::int AS "total"
        FROM "ProcessManagerInstance"
        WHERE 1 = 1
        ${nameFilter}
        ${searchFilter}
      `),
    ]);

    // Per-row outbox trouble for just this page's instances. The tuple filter
    // carries processName so an all-process page can never mix up two
    // processes sharing a (projectId, processKey) pair.
    const counts = new Map<string, { pending: number; dead: number }>();
    if (rows.length > 0) {
      const pairs = Prisma.join(
        rows.map((r) => Prisma.sql`(${r.processName}, ${r.projectId}, ${r.processKey})`),
      );
      const outbox = await this.prisma.$queryRaw<
        {
          processName: string;
          projectId: string;
          processKey: string;
          pending: number;
          dead: number;
        }[]
      >(Prisma.sql`
        ${skipTenantCheck({
          // Scoped to the page's (processName, projectId, processKey) tuples above.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT "processName", "projectId", "processKey",
               COUNT(*) FILTER (WHERE "status" = 'pending')::int AS "pending",
               COUNT(*) FILTER (WHERE "status" = 'dead')::int AS "dead"
        FROM "ProcessManagerOutbox"
        WHERE "status" IN ('pending', 'dead')
          AND ("processName", "projectId", "processKey") IN (${pairs})
        GROUP BY "processName", "projectId", "processKey"
      `);
      for (const o of outbox) {
        counts.set(`${o.processName} ${o.projectId} ${o.processKey}`, {
          pending: o.pending,
          dead: o.dead,
        });
      }
    }

    return {
      total: totals[0]?.total ?? 0,
      instances: rows.map((r) => {
        const c = counts.get(`${r.processName} ${r.projectId} ${r.processKey}`);
        return {
          processName: r.processName,
          projectId: r.projectId,
          processKey: r.processKey,
          tenantId: r.tenantId,
          revision: r.revision,
          nextWakeAt: r.nextWakeAt?.getTime() ?? null,
          updatedAt: r.updatedAt.getTime(),
          pendingMessages: c?.pending ?? 0,
          deadMessages: c?.dead ?? 0,
        };
      }),
    };
  }

  async findUpcomingWakes(params: { limit: number }): Promise<ProcessWakeRow[]> {
    const rows = await this.prisma.$queryRaw<
      {
        processName: string;
        projectId: string;
        processKey: string;
        nextWakeAt: Date;
      }[]
    >(Prisma.sql`
      ${skipTenantCheck({
        // Cross-tenant ops listing; rows carry their project identity.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "processName", "projectId", "processKey", "nextWakeAt"
      FROM "ProcessManagerInstance"
      WHERE "nextWakeAt" IS NOT NULL
      ORDER BY "nextWakeAt" ASC
      LIMIT ${Math.min(Math.max(params.limit, 1), 200)}
    `);
    return rows.map((r) => ({
      processName: r.processName,
      projectId: r.projectId,
      processKey: r.processKey,
      nextWakeAt: r.nextWakeAt.getTime(),
    }));
  }

  async listOutboxMessages(params: {
    ref: ProcessRef;
    page: number;
    pageSize: number;
  }): Promise<{ messages: ProcessOutboxMessageView[]; total: number }> {
    const where = {
      processName: params.ref.processName,
      projectId: params.ref.projectId,
      processKey: params.ref.processKey,
    };
    const [rows, total] = await Promise.all([
      this.prisma.processManagerOutbox.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
      }),
      this.prisma.processManagerOutbox.count({ where }),
    ]);
    return {
      total,
      messages: rows.map((r) => ({
        id: r.id,
        messageKey: r.messageKey,
        intentType: r.intentType,
        status: r.status,
        attempts: r.attempts,
        nextAttemptAt: r.nextAttemptAt.getTime(),
        leasedUntil: r.leasedUntil?.getTime() ?? null,
        createdAt: r.createdAt.getTime(),
        sourceEventId: r.sourceEventId,
        traceId: extractTraceIdFromCarrier(r.traceCarrier),
        payload: r.payload,
      })),
    };
  }

  /**
   * Every retired message across the fleet, newest retirement first.
   */
  async listDeadMessages(params: {
    processName?: string;
    page: number;
    pageSize: number;
  }): Promise<{ messages: DeadOutboxMessageView[]; total: number }> {
    // Raw, like every other fleet-wide read here: the multitenancy guard
    // rejects a Prisma query on this model without a `projectId`, and a
    // dead-letter sweep has no single project to name. It skips the tenant
    // check as `countByProcessName` does, and the surface is ops-gated.
    const nameFilter = params.processName
      ? Prisma.sql`AND "processName" = ${params.processName}`
      : Prisma.empty;

    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<
        (Omit<
          DeadOutboxMessageView,
          "nextAttemptAt" | "leasedUntil" | "createdAt" | "updatedAt"
        > & {
          nextAttemptAt: Date;
          leasedUntil: Date | null;
          createdAt: Date;
          updatedAt: Date;
          traceCarrier: unknown;
        })[]
      >(Prisma.sql`
        ${skipTenantCheck({
          // Cross-tenant ops dead-letter read; the surface is operator-gated.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT "id", "processName", "projectId", "processKey", "messageKey",
               "intentType", "status", "attempts", "nextAttemptAt",
               "leasedUntil", "createdAt", "updatedAt", "sourceEventId",
               "traceCarrier", "payload"
        FROM "ProcessManagerOutbox"
        WHERE "status" = 'dead'
        ${nameFilter}
        ORDER BY "updatedAt" DESC, "id" DESC
        LIMIT ${params.pageSize}
        OFFSET ${(params.page - 1) * params.pageSize}
      `),
      this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
        ${skipTenantCheck({
          // Cross-tenant ops dead-letter read; the surface is operator-gated.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT COUNT(*)::int AS "total"
        FROM "ProcessManagerOutbox"
        WHERE "status" = 'dead'
        ${nameFilter}
      `),
    ]);

    return {
      total: totals[0]?.total ?? 0,
      messages: rows.map((r) => ({
        id: r.id,
        processName: r.processName,
        projectId: r.projectId,
        processKey: r.processKey,
        messageKey: r.messageKey,
        intentType: r.intentType,
        status: r.status,
        attempts: r.attempts,
        nextAttemptAt: r.nextAttemptAt.getTime(),
        leasedUntil: r.leasedUntil?.getTime() ?? null,
        createdAt: r.createdAt.getTime(),
        updatedAt: r.updatedAt.getTime(),
        sourceEventId: r.sourceEventId,
        traceId: extractTraceIdFromCarrier(r.traceCarrier),
        payload: r.payload,
      })),
    };
  }

  /**
   * Indexing, deliberately left to ops.
   */
  async countDeadByProcessName(): Promise<DeadLetterCount[]> {
    const rows = await this.prisma.$queryRaw<
      { processName: string; count: number; oldestUpdatedAt: Date }[]
    >(Prisma.sql`
      ${skipTenantCheck({
        // Cross-tenant ops dead-letter totals; the surface is operator-gated.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "processName",
             COUNT(*)::int AS "count",
             MIN("updatedAt") AS "oldestUpdatedAt"
      FROM "ProcessManagerOutbox"
      WHERE "status" = 'dead'
      GROUP BY "processName"
      ORDER BY COUNT(*) DESC
    `);
    return rows.map((r) => ({
      processName: r.processName,
      count: r.count,
      oldestUpdatedAt: r.oldestUpdatedAt?.getTime() ?? 0,
    }));
  }

  async wakeInstanceNow(params: {
    ref: ProcessRef;
    now: number;
  }): Promise<{ woke: boolean; previousWakeAt: number | null }> {
    // The redundant top-level projectId beside the compound unique is how the
    // substrate's own store satisfies the tenancy guard; same spelling here.
    const where = {
      projectId: params.ref.projectId,
      processName_projectId_processKey: params.ref,
    };
    const existing = await this.prisma.processManagerInstance.findUnique({
      where,
      select: { nextWakeAt: true },
    });
    if (!existing) return { woke: false, previousWakeAt: null };
    await this.prisma.processManagerInstance.update({
      where,
      data: { nextWakeAt: new Date(params.now) },
    });
    return {
      woke: true,
      previousWakeAt: existing.nextWakeAt?.getTime() ?? null,
    };
  }

  async redriveDeadMessage(params: {
    ref: ProcessRef;
    messageId: string;
    now: number;
  }): Promise<DeadMessageRedrive> {
    const message = await this.prisma.processManagerOutbox.findFirst({
      where: {
        id: params.messageId,
        projectId: params.ref.projectId,
        processName: params.ref.processName,
        processKey: params.ref.processKey,
        status: "dead",
      },
      select: { messageKey: true },
    });
    if (!message) return { kind: "not_dead" };
    // Guarded on status in the WHERE too: a dispatch racing this click must
    // not have its bookkeeping clobbered by the reset. As SQL, so a write
    // parked on the row lock re-checks the committed status.
    const now = new Date(params.now);
    const updated = await this.prisma.$executeRaw`
      UPDATE "ProcessManagerOutbox"
         SET "status" = 'pending',
             "attempts" = 0,
             "nextAttemptAt" = ${now},
             "leasedUntil" = NULL,
             "leaseToken" = NULL,
             "updatedAt" = ${now}
       WHERE "id" = ${params.messageId}
         AND "projectId" = ${params.ref.projectId}
         AND "status" = 'dead'
    `;
    if (updated === 0) return { kind: "not_dead" };
    return { kind: "redriven", messageKey: message.messageKey };
  }

  async discardDeadMessage(params: {
    ref: ProcessRef;
    messageId: string;
    now: number;
  }): Promise<DeadMessageDiscard> {
    const message = await this.prisma.processManagerOutbox.findFirst({
      where: {
        id: params.messageId,
        projectId: params.ref.projectId,
        processName: params.ref.processName,
        processKey: params.ref.processKey,
        status: "dead",
      },
      select: { messageKey: true },
    });
    if (!message) return { kind: "not_dead" };
    // A mark, not a delete: the row is retained as its own audit trail.
    // Guarded on status in the WHERE, same as the redrive: only a dead row
    // can be discarded, so a racing redrive keeps its win.
    const updated = await this.prisma.$executeRaw`
      UPDATE "ProcessManagerOutbox"
         SET "status" = 'discarded',
             "updatedAt" = ${new Date(params.now)}
       WHERE "id" = ${params.messageId}
         AND "projectId" = ${params.ref.projectId}
         AND "status" = 'dead'
    `;
    if (updated === 0) return { kind: "not_dead" };
    return { kind: "discarded", messageKey: message.messageKey };
  }

  async redriveAllDeadMessages(params: { processName?: string; now: number }): Promise<number> {
    const now = new Date(params.now);
    const nameFilter = params.processName
      ? Prisma.sql`AND "processName" = ${params.processName}`
      : Prisma.empty;
    // Raw, like the fleet-wide reads: a dead-letter sweep has no single
    // project to name for the tenancy guard, and the surface is operator-gated.
    return this.prisma.$executeRaw(Prisma.sql`
      ${skipTenantCheck({
        // Cross-tenant ops dead-letter recovery; the surface is operator-gated.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "ProcessManagerOutbox"
      SET "status" = 'pending',
          "attempts" = 0,
          -- Spread over a minute rather than making every message due at the
          -- same instant: a fleet redrive can release thousands of intents,
          -- and handing the dispatcher one due batch the size of the whole
          -- backlog is how a recovery becomes the next incident.
          "nextAttemptAt" =
            CAST(${now} AS timestamptz) + (random() * interval '60 seconds'),
          "leasedUntil" = NULL,
          "leaseToken" = NULL,
          "updatedAt" = ${now}
      -- The status guard is repeated on the UPDATE itself, not left to the
      -- subquery. The subquery picks ids under one snapshot and the UPDATE
      -- locks them under another, so a concurrent single-row redrive or
      -- discard that landed in between would otherwise be clobbered. The
      -- single-row paths guard the same way for the same reason.
      WHERE "status" = 'dead'
        AND "id" IN (
          SELECT "id" FROM "ProcessManagerOutbox"
          WHERE "status" = 'dead'
          ${nameFilter}
          LIMIT ${BULK_RECOVERY_LIMIT}
        )
    `);
  }

  async discardAllDeadMessages(params: { processName?: string; now: number }): Promise<number> {
    const now = new Date(params.now);
    const nameFilter = params.processName
      ? Prisma.sql`AND "processName" = ${params.processName}`
      : Prisma.empty;
    return this.prisma.$executeRaw(Prisma.sql`
      ${skipTenantCheck({
        // Cross-tenant ops dead-letter recovery; the surface is operator-gated.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "ProcessManagerOutbox"
      SET "status" = 'discarded',
          "updatedAt" = ${now}
      -- Guarded on the UPDATE too; see redriveAllDeadMessages.
      WHERE "status" = 'dead'
        AND "id" IN (
          SELECT "id" FROM "ProcessManagerOutbox"
          WHERE "status" = 'dead'
          ${nameFilter}
          LIMIT ${BULK_RECOVERY_LIMIT}
        )
    `);
  }

  async findAttempts(params: {
    outboxId: string;
    projectId: string;
  }): Promise<OutboxAttemptView[]> {
    const rows = await this.prisma.processManagerOutboxAttempt.findMany({
      where: { outboxId: params.outboxId, projectId: params.projectId },
      // Chronological, not by attempt number: a redrive resets `attempts`, so
      // ordering by it would interleave a message's second life with its
      // first. `id` breaks ties within a millisecond.
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      // Bounded: this sits behind a tRPC query an operator can open on any
      // message, and a message redriven repeatedly accumulates an attempt row
      // per failure with no ceiling of its own.
      take: ATTEMPT_HISTORY_LIMIT,
    });
    return rows.map((r) => ({
      id: r.id,
      attempt: r.attempt,
      occurredAt: r.occurredAt.getTime(),
      outcome: r.outcome,
      errorType: r.errorType,
      errorMessage: r.errorMessage,
      retryAfterMs: r.retryAfterMs,
    }));
  }

  async releaseLapsedLease(params: {
    ref: ProcessRef;
    messageId: string;
    now: number;
  }): Promise<LapsedLeaseRelease> {
    const now = new Date(params.now);
    const message = await this.prisma.processManagerOutbox.findFirst({
      where: {
        id: params.messageId,
        projectId: params.ref.projectId,
        processName: params.ref.processName,
        processKey: params.ref.processKey,
      },
      select: { messageKey: true },
    });
    if (!message) return { kind: "not_lapsed" };
    // The lapsed check lives in the WHERE, not just in the read above: a
    // delivery that renews or completes between the read and this write must
    // win the race.
    const updated = await this.prisma.$executeRaw`
      UPDATE "ProcessManagerOutbox"
         SET "leasedUntil" = NULL,
             "leaseToken" = NULL,
             "nextAttemptAt" = ${now},
             "updatedAt" = ${now}
       WHERE "id" = ${params.messageId}
         AND "projectId" = ${params.ref.projectId}
         AND "status" = 'pending'
         AND "leasedUntil" < ${now}
    `;
    if (updated === 0) return { kind: "not_lapsed" };
    return { kind: "released", messageKey: message.messageKey };
  }
}

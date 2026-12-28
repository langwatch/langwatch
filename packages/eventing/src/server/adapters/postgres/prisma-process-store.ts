import { generate } from "@langwatch/ksuid";
import { skipTenantCheck } from "@langwatch/prisma-client";
import {
  type PrismaClient,
  Prisma,
  type ProcessManagerInstance,
  type ProcessManagerOutbox,
} from "@langwatch/prisma-client/generated";
import { Temporal, toDate } from "@langwatch/time";

import { safeDiagnosticError } from "../../../process-manager/failureDiagnostic.ts";
import type { JsonValue } from "../../../process-manager/json.ts";
import type { ProcessRef } from "../../../process-manager/processManager.types.ts";
import { deriveInboxKey } from "../../../process-manager/stores/inboxKey.ts";
import { toJsonPath } from "../../../process-manager/stores/persistedPath.ts";
import type {
  AppendIntentsResult,
  CallerTransaction,
  CommitResult,
  DueWake,
  FailedOutboxAttempt,
  LeasedOutboxMessageRecord,
  NewOutboxMessage,
  OutboxMessageIdentity,
  OutboxMessageRecord,
  PersistedProcessInstance,
  PersistedRewrite,
  PersistedRowSelection,
  ProcessCommit,
  ProcessStore,
  ProcessTransaction,
  TransactResult,
} from "../../../process-manager/stores/processStore.types.ts";
import type { EventingProcessPersistenceDatabase } from "../../process-persistence.database.ts";

const PROCESS_MANAGER_INSTANCE_KSUID_RESOURCE = "pminstance";
const PROCESS_MANAGER_INBOX_KSUID_RESOURCE = "pminbox";
const PROCESS_MANAGER_OUTBOX_KSUID_RESOURCE = "pmoutbox";

function isProcessPersistencePrismaClient(
  database: EventingProcessPersistenceDatabase,
): database is PrismaClient {
  const hasFunction = (name: string): boolean => typeof Reflect.get(database, name) === "function";
  const hasObject = (name: string): boolean => typeof Reflect.get(database, name) === "object";
  return (
    hasFunction("$executeRaw") &&
    hasFunction("$queryRaw") &&
    hasFunction("$transaction") &&
    hasObject("processManagerInbox") &&
    hasObject("processManagerInstance") &&
    hasObject("processManagerOutbox") &&
    hasObject("processManagerOutboxAttempt")
  );
}

/** A Prisma client over the process tables; under extensions a transaction has `$transaction`. */
function isPrismaTransactionClient(
  transaction: CallerTransaction,
): transaction is Prisma.TransactionClient {
  return (
    typeof Reflect.get(transaction, "processManagerOutbox") === "object" &&
    typeof Reflect.get(transaction, "$executeRaw") === "function"
  );
}

class DuplicateInboxRollback extends Error {}

/** One instance a wake claim took, with the due time it held before the claim moved it. */
type ClaimedWakeRow = Pick<
  ProcessManagerInstance,
  "processName" | "projectId" | "processKey" | "revision"
> & { wakeAt: Date };

/** A commit or transaction before its read: `decide` sees the row the lock is holding. */
type LockedWrite<State> = Omit<ProcessTransaction<State>, "apply"> & {
  decide: (
    existing: PersistedProcessInstance<State> | null,
  ) =>
    | { outcome: "revisionConflict" }
    | ({ outcome: "write" } & ReturnType<ProcessTransaction<State>["apply"]>);
};

function toInstance<State>(
  ref: ProcessRef,
  row: ProcessManagerInstance,
): PersistedProcessInstance<State> {
  return {
    ref,
    tenantId: row.tenantId,
    ...(row.userId === null ? {} : { userId: row.userId }),
    state: row.state as State,
    revision: row.revision,
    nextWakeAt: row.nextWakeAt?.getTime() ?? null,
    updatedAt: row.updatedAt.getTime(),
  };
}

function refWhere(ref: ProcessRef) {
  return {
    processName: ref.processName,
    projectId: ref.projectId,
    processKey: ref.processKey,
  };
}

function refLockKey(ref: ProcessRef): string {
  return JSON.stringify([ref.processName, ref.projectId, ref.processKey]);
}

/**
 * Serialises writers of one process reference until the transaction ends. Revision remains an
 * explicit compare-and-swap; the lock also closes the absent-row race for the first write.
 */
async function lockRef({
  tx,
  ref,
}: {
  tx: Prisma.TransactionClient;
  ref: ProcessRef;
}): Promise<void> {
  await tx.$queryRaw`
          ${skipTenantCheck({
            // Advisory-lock helper, key is process-ref-bounded.
            SKIP_TENANT_CHECK: true,
          })}
          WITH process_lock AS MATERIALIZED (
            SELECT pg_advisory_xact_lock(
              hashtextextended(${refLockKey(ref)}, 0)
            )
          )
          SELECT 1 AS "acquired" FROM process_lock
        `;
}

function asDate(epochMs: number) {
  return toDate(Temporal.Instant.fromEpochMilliseconds(epochMs));
}

function toJsonInput(value: JsonValue): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : value;
}

function toTraceCarrier(value: Prisma.JsonValue): Record<string, string> {
  // The service creates this value as Record<string, string> and the adapter
  // writes it unchanged. Domain validation deliberately remains outside the
  // persistence layer.
  return value as Record<string, string>;
}

function toMessage(row: ProcessManagerOutbox): OutboxMessageRecord {
  return {
    processName: row.processName,
    projectId: row.projectId,
    processKey: row.processKey,
    tenantId: row.tenantId,
    ...(row.userId === null ? {} : { userId: row.userId }),
    messageKey: row.messageKey,
    intentType: row.intentType,
    payload: row.payload as JsonValue,
    traceCarrier: toTraceCarrier(row.traceCarrier),
    sourceEventId: row.sourceEventId,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt.getTime(),
    leaseToken: row.leaseToken,
    createdAt: row.createdAt.getTime(),
  };
}

function toLeasedMessage(row: ProcessManagerOutbox): LeasedOutboxMessageRecord {
  const message = toMessage(row);
  if (message.leaseToken === null) {
    throw new Error(`Leased outbox message ${row.id} has no lease token`);
  }
  return { ...message, leaseToken: message.leaseToken };
}

/**
 * Timeouts for the commit transaction. The two knobs cover different windows, and only one of
 * them covers the lock.
 */
const COMMIT_TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 20_000,
} as const;

/** Rows one rewrite page holds in memory; a batch's payload can be large. */
const REWRITE_PAGE_SIZE = 100;

/** The rewrite's row filter over an instance's state or an outbox row's payload. */
function rewriteRowFilter({
  rows,
  persisted,
  writtenAt,
}: {
  rows: PersistedRowSelection;
  persisted: Prisma.Sql;
  writtenAt: Prisma.Sql;
}): Prisma.Sql {
  if ("processKeys" in rows) {
    return Prisma.sql`"processKey" = ANY(${[...rows.processKeys]}::text[])`;
  }
  const atPaths = rows.paths.map(
    (path) => Prisma.sql`EXISTS (
      SELECT 1
      FROM jsonb_path_query(${persisted}, CAST(${toJsonPath(path)}::text AS jsonpath)) AS held
      WHERE held #>> '{}' = ANY(${[...rows.values]}::text[])
    )`,
  );
  return Prisma.sql`${writtenAt} >= ${asDate(rows.writtenSince)}
    AND (${Prisma.join(atPaths, " OR ")})`;
}

/** No instance named, or no value or path to look for. */
function selectsNothing(rows: PersistedRowSelection): boolean {
  if ("processKeys" in rows) return rows.processKeys.length === 0;
  return rows.values.length === 0 || rows.paths.length === 0;
}

/** Durable Postgres implementation of the process state/inbox/outbox port. */
/** The sweep's dispatched-outbox delete, shared with the test that plans it. */
export function dispatchedOutboxSweepDelete(params: { before: number; limit: number }): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM "ProcessManagerOutbox"
    WHERE "id" IN (
      SELECT "id" FROM "ProcessManagerOutbox"
      WHERE "status" = 'dispatched'::"ProcessManagerOutboxStatus"
        AND "dispatchedAt" < ${asDate(params.before)}
      LIMIT ${params.limit}
    )
  `;
}

/** The sweep's consumed-inbox delete, shared with the test that plans it. */
export function consumedInboxSweepDelete(params: { before: number; limit: number }): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM "ProcessManagerInbox"
    WHERE "id" IN (
      SELECT "id" FROM "ProcessManagerInbox"
      WHERE "consumedAt" < ${asDate(params.before)}
      LIMIT ${params.limit}
    )
  `;
}

export class PrismaProcessStore implements ProcessStore {
  static create(options: { database: EventingProcessPersistenceDatabase }): PrismaProcessStore {
    if (!isProcessPersistencePrismaClient(options.database)) {
      throw new Error("PrismaProcessStore requires a generated Prisma client instance.");
    }
    return new PrismaProcessStore(options.database);
  }

  readonly #prisma: PrismaClient;

  private constructor(prisma: PrismaClient) {
    this.#prisma = prisma;
  }

  async findByRef<State = unknown>(params: {
    ref: ProcessRef;
  }): Promise<PersistedProcessInstance<State> | null> {
    const row = await this.#prisma.processManagerInstance.findUnique({
      where: {
        projectId: params.ref.projectId,
        processName_projectId_processKey: refWhere(params.ref),
      },
    });
    if (!row) return null;
    return toInstance<State>(params.ref, row);
  }

  async hasConsumedSource(params: { ref: ProcessRef; sourceEventId: string }): Promise<boolean> {
    const row = await this.#prisma.processManagerInbox.findUnique({
      where: {
        projectId: params.ref.projectId,
        processName_projectId_sourceEventKey: {
          processName: params.ref.processName,
          projectId: params.ref.projectId,
          sourceEventKey: deriveInboxKey(params.sourceEventId),
        },
      },
      select: { id: true },
    });
    return row !== null;
  }

  async commit<State = unknown>(commit: ProcessCommit<State>): Promise<CommitResult> {
    const { expectedRevision, state, nextWakeAt, messages, ...write } = commit;
    return this.writeUnderLock<State>({
      ...write,
      decide: (existing) =>
        (existing?.revision ?? 0) === expectedRevision
          ? { outcome: "write", state, nextWakeAt, messages }
          : { outcome: "revisionConflict" },
    });
  }

  async transact<State = unknown>(transaction: ProcessTransaction<State>): Promise<TransactResult> {
    const { apply, ...write } = transaction;
    const result = await this.writeUnderLock<State>({
      ...write,
      decide: (existing) => ({ outcome: "write", ...apply(existing) }),
    });
    if (result.outcome === "revisionConflict") {
      // Unreachable while the read sits inside the lock; firing means it no longer does.
      throw safeDiagnosticError(
        `process transact reported a revision conflict on ${write.ref.processName}/${write.ref.processKey}`,
      );
    }
    return result;
  }

  private async writeUnderLock<State>(write: LockedWrite<State>): Promise<CommitResult> {
    try {
      return await this.#prisma.$transaction(
        (tx) => this.commitWithinTransaction(tx, write),
        COMMIT_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof DuplicateInboxRollback) {
        return { outcome: "duplicateEvent" };
      }
      throw error;
    }
  }

  /**
   * The one write body behind `commit` and `transact`: advisory lock, inbox dedup, the instance
   * read INSIDE the lock, the caller's decision on it, CAS'd upsert and outbox inserts.
   */
  private async commitWithinTransaction<State = unknown>(
    tx: Prisma.TransactionClient,
    write: LockedWrite<State>,
  ): Promise<CommitResult> {
    await lockRef({ tx, ref: write.ref });

    if (write.sourceEventId !== null) {
      const duplicate = await tx.processManagerInbox.findUnique({
        where: {
          projectId: write.ref.projectId,
          processName_projectId_sourceEventKey: {
            processName: write.ref.processName,
            projectId: write.ref.projectId,
            sourceEventKey: deriveInboxKey(write.sourceEventId),
          },
        },
        select: { id: true },
      });
      if (duplicate) return { outcome: "duplicateEvent" as const };
    }

    const row = await tx.processManagerInstance.findUnique({
      where: {
        projectId: write.ref.projectId,
        processName_projectId_processKey: refWhere(write.ref),
      },
    });
    const existing = row === null ? null : toInstance<State>(write.ref, row);
    const actualRevision = existing?.revision ?? 0;
    const decided = write.decide(existing);
    if (decided.outcome === "revisionConflict") {
      return { outcome: "revisionConflict" as const, actualRevision };
    }
    const commit: ProcessCommit<State> = {
      ref: write.ref,
      tenantId: write.tenantId,
      ...(write.userId === undefined ? {} : { userId: write.userId }),
      sourceEventId: write.sourceEventId,
      expectedRevision: actualRevision,
      state: decided.state,
      nextWakeAt: decided.nextWakeAt,
      messages: decided.messages,
      now: write.now,
    };

    const revision = actualRevision + 1;
    const instanceData = {
      tenantId: commit.tenantId,
      userId: commit.userId ?? null,
      state: toJsonInput(commit.state as JsonValue),
      revision,
      nextWakeAt: commit.nextWakeAt === null ? null : asDate(commit.nextWakeAt),
      updatedAt: asDate(commit.now),
    };

    const conflict = await this.upsertInstanceRow({ tx, commit, actualRevision, instanceData });
    if (conflict) return conflict;

    if (commit.sourceEventId !== null) {
      const inbox = await tx.processManagerInbox.createMany({
        data: [
          {
            id: generate(PROCESS_MANAGER_INBOX_KSUID_RESOURCE).toString(),
            ...refWhere(commit.ref),
            tenantId: commit.tenantId,
            sourceEventId: commit.sourceEventId,
            sourceEventKey: deriveInboxKey(commit.sourceEventId),
            consumedAt: asDate(commit.now),
          },
        ],
        skipDuplicates: true,
      });
      // The source-event uniqueness spans process keys. If another ref
      // won that race, roll back the state CAS before reporting duplicate.
      if (inbox.count !== 1) throw new DuplicateInboxRollback();
    }

    const { insertedMessageKeys, duplicateMessageKeys } = await this.insertOutboxMessages(
      tx,
      commit,
    );

    return {
      outcome: "committed" as const,
      revision,
      insertedMessageKeys,
      duplicateMessageKeys,
    };
  }

  /**
   * Inserts or updates the instance row for the CAS'd revision. Returns a
   * `revisionConflict` result if another commit won the race, or `null` on
   * success.
   */
  private async upsertInstanceRow<State>({
    tx,
    commit,
    actualRevision,
    instanceData,
  }: {
    tx: Prisma.TransactionClient;
    commit: ProcessCommit<State>;
    actualRevision: number;
    instanceData: {
      tenantId: string;
      userId: string | null;
      state: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      revision: number;
      nextWakeAt: Date | null;
      updatedAt: Date;
    };
  }): Promise<CommitResult | null> {
    if (actualRevision === 0) {
      const inserted = await tx.processManagerInstance.createMany({
        data: [
          {
            id: generate(PROCESS_MANAGER_INSTANCE_KSUID_RESOURCE).toString(),
            ...refWhere(commit.ref),
            ...instanceData,
          },
        ],
        skipDuplicates: true,
      });
      if (inserted.count === 1) return null;
    } else {
      const updated = await tx.processManagerInstance.updateMany({
        where: {
          ...refWhere(commit.ref),
          revision: commit.expectedRevision,
        },
        data: instanceData,
      });
      if (updated.count === 1) return null;
    }
    return this.reportRevisionConflict(tx, commit.ref);
  }

  /** Re-reads the current revision after a lost CAS and reports the conflict. */
  private async reportRevisionConflict(
    tx: Prisma.TransactionClient,
    ref: ProcessRef,
  ): Promise<CommitResult> {
    const current = await tx.processManagerInstance.findUnique({
      where: {
        projectId: ref.projectId,
        processName_projectId_processKey: refWhere(ref),
      },
      select: { revision: true },
    });
    return {
      outcome: "revisionConflict" as const,
      actualRevision: current?.revision ?? 0,
    };
  }

  /** Inserts the commit's outbox messages, sorting each into inserted vs. duplicate. */
  private async insertOutboxMessages<State>(
    tx: Prisma.TransactionClient,
    commit: ProcessCommit<State>,
  ): Promise<{ insertedMessageKeys: string[]; duplicateMessageKeys: string[] }> {
    const insertedMessageKeys: string[] = [];
    const duplicateMessageKeys: string[] = [];
    for (const message of commit.messages) {
      const inserted = await tx.processManagerOutbox.createMany({
        data: [
          {
            id: generate(PROCESS_MANAGER_OUTBOX_KSUID_RESOURCE).toString(),
            ...refWhere(commit.ref),
            tenantId: commit.tenantId,
            userId: message.userId ?? null,
            messageKey: message.messageKey,
            intentType: message.intentType,
            payload: toJsonInput(message.payload),
            traceCarrier: message.traceCarrier,
            sourceEventId: commit.sourceEventId,
            status: "pending",
            attempts: 0,
            nextAttemptAt: asDate(commit.now),
            leasedUntil: null,
            leaseToken: null,
            dispatchedAt: null,
            createdAt: asDate(commit.now),
            updatedAt: asDate(commit.now),
          },
        ],
        skipDuplicates: true,
      });
      (inserted.count === 1 ? insertedMessageKeys : duplicateMessageKeys).push(message.messageKey);
    }
    return { insertedMessageKeys, duplicateMessageKeys };
  }

  /**
   * The transient path: one idempotent multi-row insert, no advisory lock, no instance row and no
   * inbox row (see {@link AppendIntentsResult}). `skipDuplicates` makes the absent transaction
   * safe; given the caller's transaction, the rows are written through it and share its fate.
   */
  async appendIntents(params: {
    ref: ProcessRef;
    tenantId: string;
    userId?: string;
    sourceEventId: string | null;
    messages: NewOutboxMessage[];
    now: number;
    transaction?: CallerTransaction;
  }): Promise<AppendIntentsResult> {
    const client = this.#appendClient(params.transaction);
    if (params.messages.length === 0) {
      return { insertedMessageKeys: [], duplicateMessageKeys: [] };
    }
    const at = asDate(params.now);
    const inserted = await client.processManagerOutbox.createMany({
      data: params.messages.map((message) => ({
        id: generate(PROCESS_MANAGER_OUTBOX_KSUID_RESOURCE).toString(),
        ...refWhere(params.ref),
        tenantId: params.tenantId,
        userId: message.userId ?? params.userId ?? null,
        messageKey: message.messageKey,
        intentType: message.intentType,
        payload: toJsonInput(message.payload),
        traceCarrier: message.traceCarrier,
        sourceEventId: params.sourceEventId,
        status: "pending" as const,
        attempts: 0,
        nextAttemptAt: at,
        leasedUntil: null,
        leaseToken: null,
        dispatchedAt: null,
        createdAt: at,
        updatedAt: at,
      })),
      skipDuplicates: true,
    });

    const keys = params.messages.map((message) => message.messageKey);
    // The overwhelmingly common case is a clean insert, and it costs no second read. Only a
    // partial insert has to ask which keys were already there, and only to REPORT them — the
    // rows themselves are already right either way, so this read is diagnostic and never
    // load-bearing.
    if (inserted.count === keys.length) {
      return { insertedMessageKeys: keys, duplicateMessageKeys: [] };
    }
    const preexisting = await client.processManagerOutbox.findMany({
      where: {
        projectId: params.ref.projectId,
        processName: params.ref.processName,
        messageKey: { in: keys },
        createdAt: { lt: at },
      },
      select: { messageKey: true },
    });
    const duplicates = new Set(preexisting.map((row) => row.messageKey));
    return {
      insertedMessageKeys: keys.filter((key) => !duplicates.has(key)),
      duplicateMessageKeys: keys.filter((key) => duplicates.has(key)),
    };
  }

  /** The client an append writes through: the caller's transaction when it passed one. */
  #appendClient(transaction: CallerTransaction | undefined): Prisma.TransactionClient {
    if (transaction === undefined) return this.#prisma;
    if (!isPrismaTransactionClient(transaction)) {
      throw new Error("appendIntents joins only a Prisma transaction over the process tables.");
    }
    return transaction;
  }

  async findMessagesByRef(params: { ref: ProcessRef }): Promise<OutboxMessageRecord[]> {
    const rows = await this.#prisma.processManagerOutbox.findMany({
      where: refWhere(params.ref),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toMessage);
  }

  async countPendingMessages(params: {
    ref: ProcessRef;
    intentType: string;
  }): Promise<{ count: number; nextAttemptAt: number | null }> {
    const aggregate = await this.#prisma.processManagerOutbox.aggregate({
      where: { ...refWhere(params.ref), intentType: params.intentType, status: "pending" },
      _count: { _all: true },
      _min: { nextAttemptAt: true },
    });
    return {
      count: aggregate._count._all,
      nextAttemptAt: aggregate._min.nextAttemptAt?.getTime() ?? null,
    };
  }

  async leaseDueMessages(params: {
    now: number;
    limit: number;
    leaseDurationMs: number;
    processNames?: readonly string[];
  }): Promise<LeasedOutboxMessageRecord[]> {
    if (params.limit <= 0) return [];
    if (params.processNames && params.processNames.length === 0) return [];
    const now = asDate(params.now);
    const leasedUntil = asDate(params.now + params.leaseDurationMs);
    const leaseBatchToken = generate(PROCESS_MANAGER_OUTBOX_KSUID_RESOURCE).toString();
    const processNameFilter = params.processNames
      ? Prisma.sql`AND "processName" IN (${Prisma.join([...params.processNames])})`
      : Prisma.empty;
    // Deliberately NOT an interactive transaction: the claim is one statement,
    // already atomic, its row locks held to the UPDATE. Wrapping it took a
    // pooled connection per poll, once a second per process manager, and the
    // pool ran out — "Unable to start a transaction in the given time" on
    // every claim, which stalls every pipeline the outbox feeds.
    const rows = await this.#prisma.$queryRaw<ProcessManagerOutbox[]>(Prisma.sql`
        ${skipTenantCheck({
          // Outbox claim is cross-project worker infrastructure by design.
          SKIP_TENANT_CHECK: true,
        })}
        WITH candidates AS (
          SELECT "id"
          FROM "ProcessManagerOutbox"
          WHERE "status" = 'pending'::"ProcessManagerOutboxStatus"
            AND "nextAttemptAt" <= ${now}
            AND ("leasedUntil" IS NULL OR "leasedUntil" <= ${now})
            ${processNameFilter}
          ORDER BY "nextAttemptAt" ASC, "createdAt" ASC, "id" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${params.limit}
        )
        UPDATE "ProcessManagerOutbox" AS outbox
        SET "leasedUntil" = ${leasedUntil},
            "leaseToken" = CAST(${leaseBatchToken} AS TEXT) || ':' || outbox."id",
            "attempts" = outbox."attempts" + 1,
            "updatedAt" = ${now}
        FROM candidates
        WHERE outbox."id" = candidates."id"
        RETURNING outbox.*
    `);
    return rows.map(toLeasedMessage);
  }

  async probe(): Promise<void> {
    await this.#prisma.$queryRaw(Prisma.sql`
        ${skipTenantCheck({
          // Reads no row: the pressure gate only times the round trip.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT 1
    `);
  }

  async markDispatched(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
  }): Promise<{ applied: boolean }> {
    // One statement with its conditions on the row, so a racing acknowledgement that waited on
    // the lock re-checks the lease as this one left it (an updateMany reads first, then writes).
    const now = asDate(params.now);
    const updated = await this.#prisma.$executeRaw`
      UPDATE "ProcessManagerOutbox"
         SET "status" = 'dispatched',
             "leasedUntil" = NULL,
             "leaseToken" = NULL,
             "dispatchedAt" = ${now},
             "updatedAt" = ${now}
       WHERE "processName" = ${params.identity.processName}
         AND "projectId" = ${params.identity.projectId}
         AND "messageKey" = ${params.identity.messageKey}
         AND "leaseToken" = ${params.leaseToken}
         AND "status" = 'pending'
    `;
    return { applied: updated === 1 };
  }

  async renewLease(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
    leaseDurationMs: number;
  }): Promise<{ applied: boolean }> {
    const updated = await this.#prisma.$executeRaw`
      UPDATE "ProcessManagerOutbox"
         SET "leasedUntil" = ${asDate(params.now + params.leaseDurationMs)},
             "updatedAt" = ${asDate(params.now)}
       WHERE "processName" = ${params.identity.processName}
         AND "projectId" = ${params.identity.projectId}
         AND "messageKey" = ${params.identity.messageKey}
         AND "leaseToken" = ${params.leaseToken}
         AND "status" = 'pending'
    `;
    return { applied: updated === 1 };
  }

  async markFailed(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
    nextAttemptAt: number;
    dead: boolean;
    refundAttempt?: boolean;
  }): Promise<{ applied: boolean }> {
    const status = params.dead ? "dead" : "pending";
    const refund = params.refundAttempt ? 1 : 0;
    const updated = await this.#prisma.$executeRaw`
      UPDATE "ProcessManagerOutbox"
         SET "status" = ${status}::"ProcessManagerOutboxStatus",
             "attempts" = GREATEST("attempts" - ${refund}, 0),
             "nextAttemptAt" = ${asDate(params.nextAttemptAt)},
             "leasedUntil" = NULL,
             "leaseToken" = NULL,
             "updatedAt" = ${asDate(params.now)}
       WHERE "processName" = ${params.identity.processName}
         AND "projectId" = ${params.identity.projectId}
         AND "messageKey" = ${params.identity.messageKey}
         AND "leaseToken" = ${params.leaseToken}
         AND "status" = 'pending'
    `;
    return { applied: updated === 1 };
  }

  async recordFailedAttempt(params: {
    identity: OutboxMessageIdentity;
    attempt: FailedOutboxAttempt;
  }): Promise<void> {
    // Two queries, failure path only: the attempt row needs the outbox row's
    // id, and updateMany cannot return it. The read uses the uniqueness
    // contract, so it is index-covered either way.
    const row = await this.#prisma.processManagerOutbox.findUnique({
      where: {
        projectId: params.identity.projectId,
        processName_projectId_messageKey: params.identity,
      },
      select: { id: true, projectId: true },
    });
    if (!row) return;
    await this.#prisma.processManagerOutboxAttempt.create({
      data: {
        outboxId: row.id,
        projectId: row.projectId,
        attempt: params.attempt.attempt,
        occurredAt: asDate(params.attempt.occurredAt),
        outcome: params.attempt.outcome,
        errorType: params.attempt.errorType,
        errorMessage: params.attempt.errorMessage,
        retryAfterMs: params.attempt.retryAfterMs ?? null,
      },
    });
  }

  async releaseLease(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
  }): Promise<{ applied: boolean }> {
    const result = await this.#prisma.processManagerOutbox.updateMany({
      where: {
        ...params.identity,
        leaseToken: params.leaseToken,
        status: "pending",
      },
      data: {
        // The decrement hands back the attempt the lease charged: the
        // delivery never started, so it must not burn retirement budget.
        attempts: { decrement: 1 },
        leasedUntil: null,
        leaseToken: null,
        updatedAt: asDate(params.now),
      },
    });
    return { applied: result.count === 1 };
  }

  async findProcessKeys(params: {
    processName: string;
    projectIds: readonly string[];
  }): Promise<string[]> {
    if (params.projectIds.length === 0) return [];
    const rows = await this.#prisma.processManagerInstance.findMany({
      where: { processName: params.processName, projectId: { in: [...params.projectIds] } },
      select: { processKey: true },
    });
    return rows.map(({ processKey }) => processKey);
  }

  async findDueWakes(params: {
    now: number;
    limit: number;
    processNames?: readonly string[];
  }): Promise<DueWake[]> {
    if (params.limit <= 0) return [];
    if (params.processNames && params.processNames.length === 0) return [];
    const processNameFilter = params.processNames
      ? Prisma.sql`AND "processName" IN (${Prisma.join([...params.processNames])})`
      : Prisma.empty;
    // Cross-project worker infrastructure by design. A plain read: it never
    // waits on a row lock, and the revision fence decides a wake two replicas
    // both handle, so row locks here would only add writes.
    const rows = await this.#prisma.$queryRaw<ProcessManagerInstance[]>(
      Prisma.sql`
        ${skipTenantCheck({
          // The due-wake scan is cross-project worker infrastructure: it finds every process
          // instance whose wake time has passed, in any project.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT *
        FROM "ProcessManagerInstance"
        WHERE "nextWakeAt" <= ${asDate(params.now)}
        ${processNameFilter}
        ORDER BY "nextWakeAt" ASC, "processName" ASC,
                 "projectId" ASC, "processKey" ASC
        LIMIT ${params.limit}
      `,
    );
    return rows.flatMap((row) =>
      row.nextWakeAt === null
        ? []
        : [
            {
              ref: {
                processName: row.processName,
                projectId: row.projectId,
                processKey: row.processKey,
              },
              revision: row.revision,
              wakeAt: row.nextWakeAt.getTime(),
            },
          ],
    );
  }

  async leaseDueWakes(params: {
    now: number;
    limit: number;
    leaseDurationMs: number;
    processNames?: readonly string[];
  }): Promise<DueWake[]> {
    if (params.limit <= 0) return [];
    if (params.processNames && params.processNames.length === 0) return [];
    const processNameFilter = params.processNames
      ? Prisma.sql`AND "processName" IN (${Prisma.join([...params.processNames])})`
      : Prisma.empty;
    // One statement claims the batch, as leaseDueMessages does: SKIP LOCKED hands concurrent
    // workers disjoint rows and never waits, and the lease keeps a claimed row out of later
    // scans. The revision is untouched, so the wake's fence still holds against any commit.
    const rows = await this.#prisma.$queryRaw<ClaimedWakeRow[]>(
      Prisma.sql`
        ${skipTenantCheck({
          // The due-wake claim is cross-project worker infrastructure: it takes every process
          // instance whose wake time has passed, in any project.
          SKIP_TENANT_CHECK: true,
        })}
        WITH due AS MATERIALIZED (
          SELECT "id", "nextWakeAt"
          FROM "ProcessManagerInstance"
          WHERE "nextWakeAt" <= ${asDate(params.now)}
          ${processNameFilter}
          ORDER BY "nextWakeAt" ASC, "processName" ASC,
                   "projectId" ASC, "processKey" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${params.limit}
        ),
        claimed AS (
          UPDATE "ProcessManagerInstance" AS instance
          SET "nextWakeAt" = ${asDate(params.now + params.leaseDurationMs)}
          FROM due
          WHERE instance."id" = due."id"
          RETURNING instance."processName", instance."projectId", instance."processKey",
                    instance."revision", due."nextWakeAt" AS "wakeAt"
        )
        SELECT * FROM claimed
        ORDER BY "wakeAt" ASC, "processName" ASC, "projectId" ASC, "processKey" ASC
      `,
    );
    return rows.map((row) => ({
      ref: {
        processName: row.processName,
        projectId: row.projectId,
        processKey: row.processKey,
      },
      revision: row.revision,
      wakeAt: row.wakeAt.getTime(),
    }));
  }

  async releaseWakeClaim(params: {
    ref: ProcessRef;
    revision: number;
    wakeAt: number;
    claimedUntil: number;
  }): Promise<{ applied: boolean }> {
    const result = await this.#prisma.processManagerInstance.updateMany({
      where: {
        ...refWhere(params.ref),
        revision: params.revision,
        nextWakeAt: asDate(params.claimedUntil),
      },
      data: { nextWakeAt: asDate(params.wakeAt) },
    });
    return { applied: result.count === 1 };
  }

  async requeueDeadMessages(params: {
    processName: string;
    projectId: string;
    processKey: string;
    messageKeyPrefix?: string;
    now: number;
  }): Promise<number> {
    const result = await this.#prisma.processManagerOutbox.updateMany({
      where: {
        processName: params.processName,
        projectId: params.projectId,
        processKey: params.processKey,
        status: "dead",
        ...(params.messageKeyPrefix ? { messageKey: { startsWith: params.messageKeyPrefix } } : {}),
      },
      data: {
        status: "pending",
        attempts: 0,
        nextAttemptAt: asDate(params.now),
        leasedUntil: null,
        leaseToken: null,
        updatedAt: asDate(params.now),
      },
    });
    return result.count;
  }

  async deleteDispatchedBefore(params: { processName: string; before: number }): Promise<number> {
    // Cross-tenant retention sweep: this prunes dispatched outbox rows for a process name
    // across every project, so it has no `projectId` predicate and the multitenancy guard would
    // otherwise throw on every scheduled prune tick, so it skips the tenant check.
    const affected = await this.#prisma.$executeRaw`
      DELETE FROM "ProcessManagerOutbox"
      WHERE "processName" = ${params.processName}
        AND "status" = 'dispatched'::"ProcessManagerOutboxStatus"
        AND "dispatchedAt" < ${asDate(params.before)}
      ${skipTenantCheck({
        // Process-manager outbox retention cross-tenant sweep (system-owned maintenance)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return affected;
  }

  // The three batched sweeps below share one shape: pick at most `limit` ids with a bounded
  // SELECT, then delete exactly those; each skips the tenant check.

  async deleteDispatchedOutboxBatch(params: { before: number; limit: number }): Promise<number> {
    if (params.limit <= 0) return 0;
    return this.#prisma.$executeRaw`
      ${dispatchedOutboxSweepDelete(params)}
      ${skipTenantCheck({
        // Process-manager retention sweep, dispatched outbox (system-owned maintenance)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async deleteDeadOutboxBatch(params: { before: number; limit: number }): Promise<number> {
    if (params.limit <= 0) return 0;
    // Only `discarded`, an operator's decision, is reaped, by the `updatedAt` its discard
    // stamped. `dead` is undelivered work nobody agreed to lose: it stays until it delivers or
    // is discarded (specs/ops/dead-letter-recovery.feature).
    return this.#prisma.$executeRaw`
      DELETE FROM "ProcessManagerOutbox"
      WHERE "id" IN (
        SELECT "id" FROM "ProcessManagerOutbox"
        WHERE "status" = 'discarded'::"ProcessManagerOutboxStatus"
          AND "updatedAt" < ${asDate(params.before)}
        LIMIT ${params.limit}
      )
      ${skipTenantCheck({
        // Process-manager retention sweep, discarded outbox (system-owned maintenance)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async deleteConsumedInboxBatch(params: { before: number; limit: number }): Promise<number> {
    if (params.limit <= 0) return 0;
    return this.#prisma.$executeRaw`
      ${consumedInboxSweepDelete(params)}
      ${skipTenantCheck({
        // Process-manager retention sweep, consumed inbox (system-owned maintenance)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async rewriteInstanceStates(params: PersistedRewrite): Promise<{ rewritten: number }> {
    if (selectsNothing(params.rows)) return { rewritten: 0 };
    const filter = rewriteRowFilter({
      rows: params.rows,
      persisted: Prisma.sql`"state"`,
      writtenAt: Prisma.sql`"updatedAt"`,
    });
    let rewritten = 0;
    let after = "";
    for (;;) {
      const page = await this.#prisma.$queryRaw<{ processKey: string }[]>`
        SELECT "processKey"
        FROM "ProcessManagerInstance"
        WHERE "processName" = ${params.processName}
          AND "projectId" = ${params.projectId}
          AND "processKey" > ${after}
          AND ${filter}
        ORDER BY "processKey" ASC
        LIMIT ${REWRITE_PAGE_SIZE}
      `;
      for (const { processKey } of page) {
        const ref = { processName: params.processName, projectId: params.projectId, processKey };
        if (await this.rewriteInstanceState({ ref, rewrite: params.rewrite })) rewritten += 1;
      }
      const last = page.at(-1);
      if (!last || page.length < REWRITE_PAGE_SIZE) return { rewritten };
      after = last.processKey;
    }
  }

  /** One instance, read and replaced inside its own lock so no transition is lost. */
  private async rewriteInstanceState({
    ref,
    rewrite,
  }: {
    ref: ProcessRef;
    rewrite: PersistedRewrite["rewrite"];
  }): Promise<boolean> {
    return this.#prisma.$transaction(async (tx) => {
      await lockRef({ tx, ref });
      const row = await tx.processManagerInstance.findUnique({
        where: { projectId: ref.projectId, processName_projectId_processKey: refWhere(ref) },
        select: { state: true },
      });
      if (row === null) return false;
      const replacement = rewrite(row.state as JsonValue);
      if (replacement === row.state) return false;
      await tx.processManagerInstance.updateMany({
        where: refWhere(ref),
        data: { state: toJsonInput(replacement), revision: { increment: 1 } },
      });
      return true;
    }, COMMIT_TRANSACTION_OPTIONS);
  }

  async rewriteOutboxPayloads(
    params: PersistedRewrite & { now: number },
  ): Promise<{ rewritten: number; leased: number }> {
    if (selectsNothing(params.rows)) return { rewritten: 0, leased: 0 };
    const filter = rewriteRowFilter({
      rows: params.rows,
      persisted: Prisma.sql`"payload"`,
      writtenAt: Prisma.sql`"createdAt"`,
    });
    let rewritten = 0;
    let leased = 0;
    let after = "";
    for (;;) {
      const page = await this.#prisma.$queryRaw<
        Pick<ProcessManagerOutbox, "id" | "payload" | "leasedUntil">[]
      >`
        SELECT "id", "payload", "leasedUntil"
        FROM "ProcessManagerOutbox"
        WHERE "processName" = ${params.processName}
          AND "projectId" = ${params.projectId}
          AND "id" > ${after}
          AND ${filter}
        ORDER BY "id" ASC
        LIMIT ${REWRITE_PAGE_SIZE}
      `;
      for (const row of page) {
        if (row.leasedUntil !== null && row.leasedUntil.getTime() > params.now) leased += 1;
        const replacement = params.rewrite(row.payload as JsonValue);
        if (replacement === row.payload) continue;
        // Nothing else writes a payload, so the row's other columns may move under this update.
        const updated = await this.#prisma.processManagerOutbox.updateMany({
          where: { id: row.id, projectId: params.projectId },
          data: { payload: toJsonInput(replacement) },
        });
        rewritten += updated.count;
      }
      const last = page.at(-1);
      if (!last || page.length < REWRITE_PAGE_SIZE) return { rewritten, leased };
      after = last.id;
    }
  }
}

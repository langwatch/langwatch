import { nanoid } from "nanoid";

import { safeDiagnosticError } from "../failureDiagnostic.ts";
import type { JsonValue } from "../json.ts";
import type { ProcessRef } from "../processManager.types.ts";
import { holdsValueAt } from "./persistedPath.ts";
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
  ProcessCommit,
  ProcessStore,
  ProcessTransaction,
  TransactResult,
} from "./processStore.types.ts";

interface StoredMessage extends OutboxMessageRecord {
  /** Epoch ms until which the message is exclusively leased; 0 = unleased. */
  leasedUntil: number;
  /** Epoch ms of the successful dispatch; null while pending/dead. */
  dispatchedAt: number | null;
  /**
   * Epoch ms of the last write to this row, mirroring the durable store's
   * `updatedAt` column. The dead-row sweep reaps by this, not `nextAttemptAt`
   * — that one still carries retry backoff, unrelated to when it was retired.
   */
  updatedAt: number;
}

/** The durable claim's order: due time, then the ref, so ties pick the same instance first. */
function compareDueWakes(
  left: { wakeAt: number; instance: { ref: ProcessRef } },
  right: { wakeAt: number; instance: { ref: ProcessRef } },
): number {
  if (left.wakeAt !== right.wakeAt) return left.wakeAt - right.wakeAt;
  return refKey(left.instance.ref) < refKey(right.instance.ref) ? -1 : 1;
}

function refKey(ref: ProcessRef): string {
  return `${ref.processName}|${ref.projectId}|${ref.processKey}`;
}

function inboxKey({ ref, sourceEventId }: { ref: ProcessRef; sourceEventId: string }): string {
  return `${ref.processName}|${ref.projectId}|${sourceEventId}`;
}

function messageKeyOf(identity: OutboxMessageIdentity): string {
  return `${identity.processName}|${identity.projectId}|${identity.messageKey}`;
}

/**
 * A dead message belonging to one process instance, optionally narrowed to a
 * message-key prefix. An absent prefix matches every dead message of the
 * instance.
 */
function isRequeueTarget(
  message: StoredMessage,
  target: {
    processName: string;
    projectId: string;
    processKey: string;
    messageKeyPrefix?: string;
  },
): boolean {
  if (message.processName !== target.processName) return false;
  if (message.projectId !== target.projectId) return false;
  if (message.processKey !== target.processKey) return false;
  if (message.status !== "dead") return false;
  return !target.messageKeyPrefix || message.messageKey.startsWith(target.messageKeyPrefix);
}

/** Whether a rewrite selects the row: by its instance, or by a value its JSON holds. */
function isSelectedForRewrite({
  row,
  persisted,
  writtenAt,
  selection,
}: {
  row: ProcessRef;
  persisted: JsonValue;
  writtenAt: number;
  selection: PersistedRewrite;
}): boolean {
  if (row.processName !== selection.processName) return false;
  if (row.projectId !== selection.projectId) return false;
  const { rows } = selection;
  if ("processKeys" in rows) return rows.processKeys.includes(row.processKey);
  if (writtenAt < rows.writtenSince) return false;
  const values = new Set(rows.values);
  return rows.paths.some((path) => holdsValueAt({ value: persisted, path, values }));
}

/**
 * In-memory ProcessStore for unit tests. Each call is synchronous under the
 * hood, so every `commit` is trivially atomic — the same all-or-nothing
 * contract the Postgres implementation must provide in one transaction.
 */
export class InMemoryProcessStore implements ProcessStore {
  private readonly instances = new Map<string, PersistedProcessInstance>();
  /** Inbox key to the epoch ms it was consumed at, which retention reaps by. */
  private readonly inbox = new Map<string, number>();
  private readonly messages = new Map<string, StoredMessage>();
  private readonly attempts = new Map<string, FailedOutboxAttempt[]>();

  private constructor() {}

  static createForTesting(): InMemoryProcessStore {
    return new InMemoryProcessStore();
  }

  static createForLocalDevelopment(): InMemoryProcessStore {
    return new InMemoryProcessStore();
  }

  async findByRef<State = unknown>(params: {
    ref: ProcessRef;
  }): Promise<PersistedProcessInstance<State> | null> {
    const [instance] = this.findInstances<State>(params.ref);
    return instance ?? null;
  }

  /** The instance at `ref`, if any; `State` is the caller's word, as the durable store's is. */
  private findInstances<State>(ref: ProcessRef): PersistedProcessInstance<State>[] {
    const instance = this.instances.get(refKey(ref));
    return instance ? [instance as PersistedProcessInstance<State>] : [];
  }

  async hasConsumedSource(params: { ref: ProcessRef; sourceEventId: string }): Promise<boolean> {
    return this.inbox.has(inboxKey(params));
  }

  async commit<State = unknown>(commit: ProcessCommit<State>): Promise<CommitResult> {
    const { ref, sourceEventId } = commit;

    if (sourceEventId !== null && this.inbox.has(inboxKey({ ref, sourceEventId }))) {
      return { outcome: "duplicateEvent" };
    }

    const existing = this.instances.get(refKey(ref));
    const actualRevision = existing?.revision ?? 0;
    if (actualRevision !== commit.expectedRevision) {
      return { outcome: "revisionConflict", actualRevision };
    }

    const revision = actualRevision + 1;
    this.instances.set(refKey(ref), {
      ref,
      tenantId: commit.tenantId,
      ...(commit.userId ? { userId: commit.userId } : {}),
      state: commit.state,
      revision,
      nextWakeAt: commit.nextWakeAt,
      updatedAt: commit.now,
    });

    const { insertedMessageKeys, duplicateMessageKeys } = this.insertMessages({
      ref,
      tenantId: commit.tenantId,
      sourceEventId,
      messages: commit.messages,
      now: commit.now,
    });

    if (sourceEventId !== null) {
      this.inbox.set(inboxKey({ ref, sourceEventId }), commit.now);
    }

    return {
      outcome: "committed",
      revision,
      insertedMessageKeys,
      duplicateMessageKeys,
    };
  }

  /**
   * Read-modify-write with no await between the read and the write, so the read handed to
   * `apply` cannot go stale: the property the durable store buys with its advisory lock.
   */
  async transact<State = unknown>(transaction: ProcessTransaction<State>): Promise<TransactResult> {
    const { ref, sourceEventId } = transaction;

    if (sourceEventId !== null && this.inbox.has(inboxKey({ ref, sourceEventId }))) {
      return { outcome: "duplicateEvent" };
    }

    const [existing] = this.findInstances<State>(ref);
    const applied = transaction.apply(existing ?? null);

    const result = await this.commit<State>({
      ref,
      tenantId: transaction.tenantId,
      ...(transaction.userId ? { userId: transaction.userId } : {}),
      sourceEventId,
      expectedRevision: existing?.revision ?? 0,
      state: applied.state,
      nextWakeAt: applied.nextWakeAt,
      messages: applied.messages,
      now: transaction.now,
    });
    if (result.outcome === "revisionConflict") {
      throw safeDiagnosticError(
        `process transact reported a revision conflict on ${ref.processName}/${ref.processKey}`,
      );
    }
    return result;
  }

  /**
   * The transient path: intents only, no instance and no inbox marker. This
   * store has no transactions to join, so a caller's transaction is ignored
   * and the shared insert, atomic per call, is the whole implementation.
   */
  async appendIntents({
    transaction: _transaction,
    ...params
  }: {
    ref: ProcessRef;
    tenantId: string;
    userId?: string;
    sourceEventId: string | null;
    messages: NewOutboxMessage[];
    now: number;
    transaction?: CallerTransaction;
  }): Promise<AppendIntentsResult> {
    return this.insertMessages(params);
  }

  /** Idempotent outbox insert by (processName, projectId, messageKey). */
  private insertMessages(params: {
    ref: ProcessRef;
    tenantId: string;
    userId?: string;
    sourceEventId: string | null;
    messages: NewOutboxMessage[];
    now: number;
  }): AppendIntentsResult {
    const { ref } = params;
    const insertedMessageKeys: string[] = [];
    const duplicateMessageKeys: string[] = [];
    for (const message of params.messages) {
      const identity = messageKeyOf({
        processName: ref.processName,
        projectId: ref.projectId,
        messageKey: message.messageKey,
      });
      if (this.messages.has(identity)) {
        duplicateMessageKeys.push(message.messageKey);
        continue;
      }
      this.messages.set(identity, {
        ...message,
        ...((message.userId ?? params.userId) ? { userId: message.userId ?? params.userId } : {}),
        processName: ref.processName,
        projectId: ref.projectId,
        processKey: ref.processKey,
        tenantId: params.tenantId,
        sourceEventId: params.sourceEventId,
        status: "pending",
        attempts: 0,
        nextAttemptAt: params.now,
        leaseToken: null,
        createdAt: params.now,
        leasedUntil: 0,
        dispatchedAt: null,
        updatedAt: params.now,
      });
      insertedMessageKeys.push(message.messageKey);
    }
    return { insertedMessageKeys, duplicateMessageKeys };
  }

  async findMessagesByRef(params: { ref: ProcessRef }): Promise<OutboxMessageRecord[]> {
    return [...this.messages.values()].filter(
      (message) =>
        message.processName === params.ref.processName &&
        message.projectId === params.ref.projectId &&
        message.processKey === params.ref.processKey,
    );
  }

  async countPendingMessages(params: {
    ref: ProcessRef;
    intentType: string;
  }): Promise<{ count: number; nextAttemptAt: number | null }> {
    let count = 0;
    let nextAttemptAt: number | null = null;
    for (const message of this.messages.values()) {
      const sameInstance =
        message.processName === params.ref.processName &&
        message.projectId === params.ref.projectId &&
        message.processKey === params.ref.processKey;
      if (!sameInstance || message.intentType !== params.intentType) continue;
      if (message.status !== "pending") continue;
      count += 1;
      if (nextAttemptAt === null || message.nextAttemptAt < nextAttemptAt) {
        nextAttemptAt = message.nextAttemptAt;
      }
    }
    return { count, nextAttemptAt };
  }

  async leaseDueMessages(params: {
    now: number;
    limit: number;
    leaseDurationMs: number;
    processNames?: readonly string[];
  }): Promise<LeasedOutboxMessageRecord[]> {
    const leased: LeasedOutboxMessageRecord[] = [];
    for (const message of this.messages.values()) {
      if (leased.length >= params.limit) break;
      if (message.status !== "pending") continue;
      if (params.processNames && !params.processNames.includes(message.processName)) continue;
      if (message.nextAttemptAt > params.now) continue;
      if (message.leasedUntil > params.now) continue;
      message.leasedUntil = params.now + params.leaseDurationMs;
      message.leaseToken = nanoid();
      message.attempts += 1;
      leased.push({ ...message, leaseToken: message.leaseToken });
    }
    return leased;
  }

  async markDispatched(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
  }): Promise<{ applied: boolean }> {
    const message = this.messages.get(messageKeyOf(params.identity));
    if (!message || message.leaseToken !== params.leaseToken) {
      return { applied: false };
    }
    message.status = "dispatched";
    message.leasedUntil = 0;
    message.leaseToken = null;
    message.dispatchedAt = params.now;
    message.updatedAt = params.now;
    return { applied: true };
  }

  async renewLease(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
    leaseDurationMs: number;
  }): Promise<{ applied: boolean }> {
    const message = this.messages.get(messageKeyOf(params.identity));
    if (!message || message.status !== "pending" || message.leaseToken !== params.leaseToken) {
      return { applied: false };
    }
    message.leasedUntil = params.now + params.leaseDurationMs;
    message.updatedAt = params.now;
    return { applied: true };
  }

  async markFailed(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
    nextAttemptAt: number;
    dead: boolean;
    refundAttempt?: boolean;
  }): Promise<{ applied: boolean }> {
    const message = this.messages.get(messageKeyOf(params.identity));
    if (!message || message.leaseToken !== params.leaseToken) {
      return { applied: false };
    }
    if (params.refundAttempt) message.attempts -= 1;
    message.status = params.dead ? "dead" : "pending";
    message.nextAttemptAt = params.nextAttemptAt;
    message.leasedUntil = 0;
    message.leaseToken = null;
    message.updatedAt = params.now;
    return { applied: true };
  }

  async recordFailedAttempt(params: {
    identity: OutboxMessageIdentity;
    attempt: FailedOutboxAttempt;
  }): Promise<void> {
    if (!this.messages.has(messageKeyOf(params.identity))) return;
    const existing = this.attempts.get(messageKeyOf(params.identity)) ?? [];
    existing.push(params.attempt);
    this.attempts.set(messageKeyOf(params.identity), existing);
  }

  /** Test read for the attempt history, mirroring the durable table. */
  findFailedAttempts(identity: OutboxMessageIdentity): FailedOutboxAttempt[] {
    return this.attempts.get(messageKeyOf(identity)) ?? [];
  }

  async releaseLease(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
  }): Promise<{ applied: boolean }> {
    const message = this.messages.get(messageKeyOf(params.identity));
    if (!message || message.leaseToken !== params.leaseToken) {
      return { applied: false };
    }
    // Hand back the attempt the lease charged: the delivery never started.
    message.attempts -= 1;
    message.leasedUntil = 0;
    message.leaseToken = null;
    message.updatedAt = params.now;
    return { applied: true };
  }

  async findProcessKeys(params: {
    processName: string;
    projectIds: readonly string[];
  }): Promise<string[]> {
    const projectIds = new Set(params.projectIds);
    const keys: string[] = [];
    for (const instance of this.instances.values()) {
      if (instance.ref.processName !== params.processName) continue;
      if (!projectIds.has(instance.ref.projectId)) continue;
      keys.push(instance.ref.processKey);
    }
    return keys;
  }

  async findDueWakes(params: {
    now: number;
    limit: number;
    processNames?: readonly string[];
  }): Promise<DueWake[]> {
    if (params.processNames && params.processNames.length === 0) return [];
    const allowed = params.processNames ? new Set(params.processNames) : undefined;
    const due: DueWake[] = [];
    for (const instance of this.instances.values()) {
      if (due.length >= params.limit) break;
      if (allowed && !allowed.has(instance.ref.processName)) continue;
      if (instance.nextWakeAt === null || instance.nextWakeAt > params.now) {
        continue;
      }
      due.push({
        ref: instance.ref,
        revision: instance.revision,
        wakeAt: instance.nextWakeAt,
      });
    }
    return due;
  }

  /**
   * The durable claim's twin: oldest due first, each claimed wake's nextWakeAt moved a lease
   * ahead with no await between the pick and the move, so concurrent callers get disjoint batches.
   */
  async leaseDueWakes(params: {
    now: number;
    limit: number;
    leaseDurationMs: number;
    processNames?: readonly string[];
  }): Promise<DueWake[]> {
    if (params.limit <= 0) return [];
    if (params.processNames && params.processNames.length === 0) return [];
    const allowed = params.processNames ? new Set(params.processNames) : undefined;
    const due = [...this.instances.entries()]
      .flatMap(([key, instance]) =>
        instance.nextWakeAt !== null &&
        instance.nextWakeAt <= params.now &&
        (!allowed || allowed.has(instance.ref.processName))
          ? [{ key, instance, wakeAt: instance.nextWakeAt }]
          : [],
      )
      .toSorted(compareDueWakes)
      .slice(0, params.limit);
    const leasedUntil = params.now + params.leaseDurationMs;
    return due.map(({ key, instance, wakeAt }) => {
      this.instances.set(key, { ...instance, nextWakeAt: leasedUntil });
      return { ref: instance.ref, revision: instance.revision, wakeAt };
    });
  }

  async releaseWakeClaim(params: {
    ref: ProcessRef;
    revision: number;
    wakeAt: number;
    claimedUntil: number;
  }): Promise<{ applied: boolean }> {
    const key = refKey(params.ref);
    const instance = this.instances.get(key);
    if (!instance || instance.revision !== params.revision) return { applied: false };
    if (instance.nextWakeAt !== params.claimedUntil) return { applied: false };
    this.instances.set(key, { ...instance, nextWakeAt: params.wakeAt });
    return { applied: true };
  }

  async deleteDispatchedBefore(params: { processName: string; before: number }): Promise<number> {
    let deleted = 0;
    for (const [key, message] of this.messages) {
      if (message.processName !== params.processName) continue;
      if (message.status !== "dispatched") continue;
      if (message.dispatchedAt === null || message.dispatchedAt >= params.before) continue;
      this.deleteMessage(key);
      deleted++;
    }
    return deleted;
  }

  /**
   * Every outbox deletion goes through here, so attempt rows leave with their
   * message on every path — the durable store cascades, and a fake that shed
   * them on only one path would model a leak the real one does not have.
   */
  private deleteMessage(key: string): void {
    this.messages.delete(key);
    this.attempts.delete(key);
  }

  async deleteDispatchedOutboxBatch(params: { before: number; limit: number }): Promise<number> {
    return this.deleteOutboxBatch(
      params,
      (message) =>
        message.status === "dispatched" &&
        message.dispatchedAt !== null &&
        message.dispatchedAt < params.before,
    );
  }

  async deleteDeadOutboxBatch(params: { before: number; limit: number }): Promise<number> {
    // Reaped by `updatedAt`, as the durable store does. Only `discarded` is reaped: a dead row
    // is undelivered work, kept until it delivers or an operator discards it.
    return this.deleteOutboxBatch(
      params,
      (message) => message.status === "discarded" && message.updatedAt < params.before,
    );
  }

  async deleteConsumedInboxBatch(params: { before: number; limit: number }): Promise<number> {
    if (params.limit <= 0) return 0;
    let deleted = 0;
    for (const [key, consumedAt] of this.inbox) {
      if (deleted >= params.limit) break;
      if (consumedAt >= params.before) continue;
      this.inbox.delete(key);
      deleted++;
    }
    return deleted;
  }

  private deleteOutboxBatch(
    params: { limit: number },
    matches: (message: StoredMessage) => boolean,
  ): number {
    if (params.limit <= 0) return 0;
    let deleted = 0;
    for (const [key, message] of this.messages) {
      if (deleted >= params.limit) break;
      if (!matches(message)) continue;
      this.deleteMessage(key);
      deleted++;
    }
    return deleted;
  }

  async requeueDeadMessages(params: {
    processName: string;
    projectId: string;
    processKey: string;
    messageKeyPrefix?: string;
    now: number;
  }): Promise<number> {
    let requeued = 0;
    for (const message of this.messages.values()) {
      if (!isRequeueTarget(message, params)) continue;
      message.status = "pending";
      message.attempts = 0;
      message.nextAttemptAt = params.now;
      message.leaseToken = null;
      message.updatedAt = params.now;
      requeued++;
    }
    return requeued;
  }

  async rewriteInstanceStates(params: PersistedRewrite): Promise<{ rewritten: number }> {
    let rewritten = 0;
    for (const [key, instance] of this.instances) {
      const state = instance.state as JsonValue;
      const selected = isSelectedForRewrite({
        row: instance.ref,
        persisted: state,
        writtenAt: instance.updatedAt,
        selection: params,
      });
      const replacement = selected ? params.rewrite(state) : state;
      if (replacement === state) continue;
      this.instances.set(key, {
        ...instance,
        state: replacement,
        revision: instance.revision + 1,
      });
      rewritten += 1;
    }
    return { rewritten };
  }

  async rewriteOutboxPayloads(
    params: PersistedRewrite & { now: number },
  ): Promise<{ rewritten: number; leased: number }> {
    let rewritten = 0;
    let leased = 0;
    for (const message of this.messages.values()) {
      const selected = isSelectedForRewrite({
        row: message,
        persisted: message.payload,
        writtenAt: message.createdAt,
        selection: params,
      });
      if (!selected) continue;
      if (message.leasedUntil > params.now) leased += 1;
      const replacement = params.rewrite(message.payload);
      if (replacement === message.payload) continue;
      message.payload = replacement;
      rewritten += 1;
    }
    return { rewritten, leased };
  }
}

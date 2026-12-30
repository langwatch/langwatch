import type { JsonValue } from "../json.ts";
import type { ProcessRef } from "../processManager.types.ts";

/** Persistence port for process-manager state, inbox, and outbox with atomic-commit semantics. */
export interface PersistedProcessInstance<State = unknown> {
  ref: ProcessRef;
  tenantId: string;
  userId?: string;
  state: State;
  /** Monotonic optimistic-concurrency counter; 1 after the first commit. */
  revision: number;
  /** Epoch ms of the next due wake-up, or null when none is scheduled. */
  nextWakeAt: number | null;
  updatedAt: number;
}

export type OutboxMessageStatus =
  | "pending"
  | "dispatched"
  | "dead"
  /** Operator-marked never-to-be-sent (specs/ops/dead-letter-recovery.feature).
   *  A mark, not a delete: the row stays as its own audit trail. */
  | "discarded";

/**
 * One FAILED delivery attempt, recorded so a dead letter can say why it died
 * without a span lookup (specs/ops/dead-letter-recovery.feature). Successes
 * write nothing.
 */
export interface FailedOutboxAttempt {
  /** 1-based attempt number, as the dispatcher counts it. */
  attempt: number;
  occurredAt: number;
  /** Whether this failure retired the message or scheduled a retry. */
  outcome: "retry_scheduled" | "dead";
  errorType: string;
  /** The safe failure diagnostic — never a raw provider body. */
  errorMessage: string;
  retryAfterMs?: number;
}

export interface NewOutboxMessage {
  messageKey: string;
  intentType: string;
  payload: JsonValue;
  /**
   * Full W3C propagation carrier (traceparent/tracestate/baggage as
   * configured) captured with propagation.inject at commit time.
   */
  traceCarrier: Record<string, string>;
  userId?: string;
}

export interface OutboxMessageRecord extends NewOutboxMessage {
  processName: string;
  projectId: string;
  processKey: string;
  tenantId: string;
  /** The inbox identity that produced this intent; null for wake commits. */
  sourceEventId: string | null;
  status: OutboxMessageStatus;
  /**
   * Delivery attempts STARTED so far, incremented at lease time (not ack) —
   * so a message whose lease keeps lapsing without an ack still crosses
   * `maxAttempts` and retires. `releaseLease` refunds the increment.
   */
  attempts: number;
  /** Epoch ms before which the message must not be leased. */
  nextAttemptAt: number;
  /** Current exclusive lease capability, or null while unleased. */
  leaseToken: string | null;
  createdAt: number;
}

/** A message returned from leaseDueMessages always has a fencing token. */
export interface LeasedOutboxMessageRecord extends OutboxMessageRecord {
  leaseToken: string;
}

export interface ProcessCommit<State = unknown> {
  ref: ProcessRef;
  tenantId: string;
  userId?: string;
  /** Inbox identity for idempotency; null for wake-driven commits guarded by expectedRevision. */
  sourceEventId: string | null;
  /** 0 when the process has never been committed. */
  expectedRevision: number;
  state: State;
  nextWakeAt: number | null;
  messages: NewOutboxMessage[];
  now: number;
}

export type CommitResult =
  | {
      outcome: "committed";
      revision: number;
      insertedMessageKeys: string[];
      /** Message keys skipped because (processName, projectId, messageKey) already exists. */
      duplicateMessageKeys: string[];
    }
  | { outcome: "duplicateEvent" }
  | { outcome: "revisionConflict"; actualRevision: number };

/**
 * A read-modify-write inside the store's own lock: the store reads the instance, hands it to
 * `apply` and writes what comes back, so no writer can lose a revision race it did not care
 * about. `apply` runs while the lock is held: pure and prompt, never I/O.
 */
export interface ProcessTransaction<State = unknown> {
  ref: ProcessRef;
  tenantId: string;
  userId?: string;
  /** Inbox identity, exactly as {@link ProcessCommit.sourceEventId}. */
  sourceEventId: string | null;
  now: number;
  apply: (current: PersistedProcessInstance<State> | null) => {
    state: State;
    nextWakeAt: number | null;
    messages: NewOutboxMessage[];
  };
}

/** {@link CommitResult} minus the outcome `transact` exists to remove. */
export type TransactResult = Exclude<CommitResult, { outcome: "revisionConflict" }>;

/**
 * A caller's open database transaction, opaque here as the process database handle is; the durable
 * adapter checks it at runtime and writes the outbox rows through it (Alex, audit R1, 2026-10-06).
 */
export type CallerTransaction = object;

/** Transient append: intents only; deterministic messageKeys required. */
export interface AppendIntentsResult {
  insertedMessageKeys: string[];
  duplicateMessageKeys: string[];
}

/** Identity of one outbox message within its uniqueness contract. */
export interface OutboxMessageIdentity {
  processName: string;
  projectId: string;
  messageKey: string;
}

export interface DueWake {
  ref: ProcessRef;
  /** Process revision the wake-up was scheduled at; stale if it moved on. */
  revision: number;
  wakeAt: number;
}

/**
 * Which of one process manager's rows to rewrite: those of the named instances, or those whose
 * JSON holds one of `values` at one of `paths`. A path is a list of keys; "*" is every array item.
 */
export type PersistedRowSelection =
  | { processKeys: readonly string[] }
  | { paths: readonly (readonly string[])[]; values: readonly string[]; writtenSince: number };

export interface PersistedRewrite {
  processName: string;
  projectId: string;
  rows: PersistedRowSelection;
  /** Pure and repeatable; answering the value it was given leaves the row as it is. */
  rewrite: (persisted: JsonValue) => JsonValue;
}

export interface ProcessStore {
  findByRef<State = unknown>(params: {
    ref: ProcessRef;
  }): Promise<PersistedProcessInstance<State> | null>;

  /**
   * Checks the inbox identity before pure evolution — `commit` remains the
   * authoritative atomic dedup fence, but this read lets a synchronous retry
   * return the already-committed state without re-running the transition.
   */
  hasConsumedSource(params: { ref: ProcessRef; sourceEventId: string }): Promise<boolean>;

  /** Atomically consume inbox, bump revision, persist state + wake, and insert messages. */
  commit<State = unknown>(commit: ProcessCommit<State>): Promise<CommitResult>;

  /** The same write with the read held inside the lock; see {@link ProcessTransaction}. */
  transact<State = unknown>(transaction: ProcessTransaction<State>): Promise<TransactResult>;

  /**
   * Appends a transient evolution's intents (see {@link AppendIntentsResult}
   * for why this is neither transactional nor inbox-backed). Idempotent — an
   * existing key reports as duplicate, so a partial write plus redelivery still converges.
   */
  appendIntents(params: {
    ref: ProcessRef;
    tenantId: string;
    userId?: string;
    /** Recorded on each row for diagnostics; nothing keys off it here. */
    sourceEventId: string | null;
    messages: NewOutboxMessage[];
    now: number;
    /** The caller's open transaction: the intents commit or roll back with its change. */
    transaction?: CallerTransaction;
  }): Promise<AppendIntentsResult>;

  /** All messages for one process, primarily for diagnostics and tests. */
  findMessagesByRef(params: { ref: ProcessRef }): Promise<OutboxMessageRecord[]>;

  /**
   * One trivial statement against the database the outbox lives in, timed by the pressure gate
   * (ADR-279). A store that cannot say, the memory one, leaves it out and gets no gate.
   */
  probe?(): Promise<void>;

  /**
   * How many of one process's messages of one intent type are pending, and the soonest any
   * becomes due: the hot append path's in-flight read, without fetching every row the ref
   * ever minted. A caller at its in-flight cap sleeps until a slot can free, not polls.
   */
  countPendingMessages(params: {
    ref: ProcessRef;
    intentType: string;
  }): Promise<{ count: number; nextAttemptAt: number | null }>;

  /**
   * Lease pending, due messages for exclusive dispatch until
   * `now + leaseDurationMs`. Leasing increments `attempts` — the returned
   * records carry the attempt number of the delivery that is about to start.
   */
  leaseDueMessages(params: {
    now: number;
    limit: number;
    leaseDurationMs: number;
    /**
     * Restrict leasing to these processNames. Each dispatcher MUST scope its
     * leases (ADR-051 §4) — unfiltered, it would lease another domain's
     * intents, fail to find a handler, and retry-churn them.
     */
    processNames?: readonly string[];
  }): Promise<LeasedOutboxMessageRecord[]>;

  /**
   * `applied: false` means the update matched no row — the lease lapsed and
   * a newer token superseded it. Callers must surface that: a fenced ack
   * means the effect may have run twice and the message is still pending.
   */
  markDispatched(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
  }): Promise<{ applied: boolean }>;

  /**
   * Push a held lease out to `now + leaseDurationMs` while its delivery runs. Fenced on the
   * token like the acknowledgements: `applied: false` means another dispatcher took the message.
   */
  renewLease(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
    leaseDurationMs: number;
  }): Promise<{ applied: boolean }>;

  /**
   * Record a failed attempt; `dead: true` retires the message permanently. `refundAttempt` hands
   * back the attempt the lease charged, for a wait on capacity that is not a failed delivery.
   */
  markFailed(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
    nextAttemptAt: number;
    dead: boolean;
    refundAttempt?: boolean;
  }): Promise<{ applied: boolean }>;

  /**
   * Append one failed attempt to the message's history. Best-effort by
   * contract: callers wrap it so a history write that fails never fails the
   * delivery accounting (the attempt entry is the only loss).
   */
  recordFailedAttempt(params: {
    identity: OutboxMessageIdentity;
    attempt: FailedOutboxAttempt;
  }): Promise<void>;

  /**
   * Return a leased message to the pool WITHOUT running it, clearing the
   * lease and refunding the attempt it charged. For a batch tail whose lease
   * budget ran out before delivery — this keeps it from outrunning its lease.
   */
  releaseLease(params: {
    identity: OutboxMessageIdentity;
    leaseToken: string;
    now: number;
  }): Promise<{ applied: boolean }>;

  /** Every instance key of one process across the named projects; empty when none exist. */
  findProcessKeys(params: {
    processName: string;
    projectIds: readonly string[];
  }): Promise<string[]>;

  /** Processes whose nextWakeAt is due, with the revision to guard against staleness. */
  findDueWakes(params: {
    now: number;
    limit: number;
    /** Restrict the global wake scan to process managers mounted here. */
    processNames?: readonly string[];
  }): Promise<DueWake[]>;

  /**
   * Claims due wakes for one worker, oldest first: each instance's nextWakeAt moves to `now +
   * leaseDurationMs`, revision untouched, so concurrent callers get disjoint batches. `wakeAt` is
   * the due time before the claim; a claim nobody commits or releases fires when its lease ends.
   */
  leaseDueWakes(params: {
    now: number;
    limit: number;
    leaseDurationMs: number;
    /** Restrict the claim to process managers mounted here. */
    processNames?: readonly string[];
  }): Promise<DueWake[]>;

  /**
   * Hands a claimed wake back unhandled: nextWakeAt returns to `wakeAt` only while the row still
   * holds the claim's lease end at the claimed revision. Every commit moves the revision, so one
   * that re-armed the wake, even at the lease end, is never overwritten.
   */
  releaseWakeClaim(params: {
    ref: ProcessRef;
    revision: number;
    wakeAt: number;
    claimedUntil: number;
  }): Promise<{ applied: boolean }>;

  /**
   * Retention for high-frequency recurring intents (ADR-052): deletes
   * DISPATCHED rows of one processName finished before `before`. Pending/dead
   * rows are never touched — dead is the operator's failure record, pending is work.
   */
  deleteDispatchedBefore(params: { processName: string; before: number }): Promise<number>;

  /** Retention sweep: delete dispatched rows across all processes. */
  deleteDispatchedOutboxBatch(params: { before: number; limit: number }): Promise<number>;

  /**
   * Retention sweep, dead-letter family: delete at most `limit` DISCARDED outbox rows last
   * touched before `before`, across every processName and project. A DEAD row is undelivered
   * work nobody agreed to lose, kept until it delivers or an operator discards it.
   */
  deleteDeadOutboxBatch(params: { before: number; limit: number }): Promise<number>;

  /** Retention sweep: delete consumed inbox rows within the redelivery horizon. */
  deleteConsumedInboxBatch(params: { before: number; limit: number }): Promise<number>;

  /**
   * Dead-letter recovery: flip DEAD rows of one process back to pending with
   * a fresh attempt budget, due immediately. Scoped by processKey, optionally
   * narrowed by messageKey prefix to requeue one endpoint without the whole domain.
   */
  requeueDeadMessages(params: {
    processName: string;
    projectId: string;
    processKey: string;
    messageKeyPrefix?: string;
    now: number;
  }): Promise<number>;

  /**
   * Erasure: replaces what selected instances keep. Only the state and its revision move, so a
   * transition that read the old state conflicts and reads again; the wake and clock stay.
   */
  rewriteInstanceStates(params: PersistedRewrite): Promise<{ rewritten: number }>;

  /**
   * Erasure: replaces the payload of selected outbox rows, in every status, and nothing else.
   * `leased` counts the selected rows a dispatcher holds at `now`: its handler already read the
   * old payload, so a caller erasing it looks again once the lease ends.
   */
  rewriteOutboxPayloads(
    params: PersistedRewrite & { now: number },
  ): Promise<{ rewritten: number; leased: number }>;
}

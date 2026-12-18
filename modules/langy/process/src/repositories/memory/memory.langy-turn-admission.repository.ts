import { generate } from "@langwatch/ksuid";
import { nowInstant, Temporal } from "@langwatch/time";

import {
  type LangyTurnAdmissionClaim,
  LangyTurnAdmissionRepository,
} from "../langy-turn-admission.repository.ts";
import type {
  LangyMemoryActiveTurn,
  LangyMemoryStore,
  LangyMemoryTurnRequest,
} from "./langy-memory.store.ts";

const PREPARING = "preparing";
const COMMITTED = "committed";
const QUEUED = "queued";
const PREPARATION_LEASE_MS = 2 * 60 * 1000;
const COMMITTED_LEASE = Temporal.Instant.from("9999-12-31T23:59:59.999Z").epochMilliseconds;
const COMMITTED_ABANDON_MS = 10 * 60 * 1000;

type ClaimInput = {
  projectId: string;
  userId: string;
  idempotencyKey: string;
  conversationId: string;
  turnId: string;
  queueWhenBusy?: boolean;
  isOldestQueued?: boolean;
};
type HeldClaim = Omit<ClaimInput, "queueWhenBusy" | "isOldestQueued"> & { claimToken: string };

/**
 * The memory twin of `PrismaLangyTurnAdmissionRepository`: the same receipt
 * and one-active-turn rules, each step synchronous, so the single thread
 * stands in for the serializable transaction.
 */
export class MemoryLangyTurnAdmissionRepository extends LangyTurnAdmissionRepository {
  static create(store: LangyMemoryStore): MemoryLangyTurnAdmissionRepository {
    return new MemoryLangyTurnAdmissionRepository(store);
  }

  private constructor(private readonly store: LangyMemoryStore) {
    super();
  }

  async claim(input: ClaimInput): Promise<LangyTurnAdmissionClaim> {
    const now = nowInstant().epochMilliseconds;
    const claimToken = generate("langy").toString();
    const leaseExpiresAt = now + PREPARATION_LEASE_MS;
    const receiptKey = this.receiptKey(input);
    const leased = leaseReceipt({
      turnRequests: this.store.turnRequests,
      receiptKey,
      input,
      claimToken,
      leaseExpiresAt,
      now,
    });
    if ("kind" in leased) return leased;
    const receipt = leased;
    const { conversationId, turnId } = receipt;
    const waitsBehind = input.queueWhenBusy && !input.isOldestQueued;
    if (waitsBehind && this.hasOlderQueued(receipt)) return queue(receipt, now);
    const held = {
      requestId: input.idempotencyKey,
      userId: input.userId,
      status: PREPARING,
      leaseOwner: claimToken,
      leaseExpiresAt,
      updatedAt: now,
    };
    const activeKey = `${input.projectId}:${conversationId}`;
    const active = this.store.activeTurns.get(activeKey);
    if (!active || active.turnId === turnId || isAbandoned(active, now)) {
      this.store.activeTurns.set(activeKey, {
        projectId: input.projectId,
        conversationId,
        turnId,
        ...held,
      });
      return { kind: "claimed", claimToken, conversationId, turnId };
    }
    if (input.queueWhenBusy) return queue(receipt, now);
    if (receipt.status === PREPARING && receipt.leaseOwner === claimToken) {
      this.store.turnRequests.delete(receiptKey);
    }
    return { kind: "busy", conversationId, heldTurnId: active.turnId };
  }

  async commit(input: HeldClaim): Promise<void> {
    const receipt = this.store.turnRequests.get(this.receiptKey(input));
    if (receipt && matchesClaim(receipt, input)) {
      receipt.status = COMMITTED;
      receipt.leaseExpiresAt = COMMITTED_LEASE;
    } else if (
      receipt?.conversationId !== input.conversationId ||
      receipt.turnId !== input.turnId ||
      receipt.status !== COMMITTED
    ) {
      throw new Error(`Langy turn admission receipt commit lost its claim for ${input.turnId}`);
    }
    const active = this.store.activeTurns.get(`${input.projectId}:${input.conversationId}`);
    if (active && matchesClaim(active, input)) {
      active.status = COMMITTED;
      active.leaseExpiresAt = COMMITTED_LEASE;
      active.updatedAt = nowInstant().epochMilliseconds;
      return;
    }
    // A matching terminal event may already have released this row; another turn's row never is.
    if (active && (active.turnId !== input.turnId || active.status !== COMMITTED)) {
      throw new Error(`Langy active-turn commit lost its claim for ${input.turnId}`);
    }
  }

  async confirmAccepted(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<void> {
    const active = this.store.activeTurns.get(`${input.projectId}:${input.conversationId}`);
    // A stale event for an older turn must never promote the conversation's newer claim.
    if (!active || active.turnId !== input.turnId) return;
    const receipt = this.store.turnRequests.get(
      this.receiptKey({
        projectId: input.projectId,
        userId: active.userId,
        idempotencyKey: active.requestId,
      }),
    );
    if (
      receipt?.conversationId === input.conversationId &&
      receipt.turnId === input.turnId &&
      receipt.status === PREPARING
    ) {
      receipt.status = COMMITTED;
      receipt.leaseExpiresAt = COMMITTED_LEASE;
    }
    active.status = COMMITTED;
    active.leaseExpiresAt = COMMITTED_LEASE;
    active.updatedAt = nowInstant().epochMilliseconds;
  }

  async abort(input: HeldClaim): Promise<void> {
    const activeKey = `${input.projectId}:${input.conversationId}`;
    const active = this.store.activeTurns.get(activeKey);
    if (active && matchesClaim(active, input)) this.store.activeTurns.delete(activeKey);
    const receiptKey = this.receiptKey(input);
    const receipt = this.store.turnRequests.get(receiptKey);
    if (receipt && matchesClaim(receipt, input)) this.store.turnRequests.delete(receiptKey);
  }

  async release(input: {
    projectId: string;
    conversationId: string;
    turnId?: string;
  }): Promise<void> {
    const key = `${input.projectId}:${input.conversationId}`;
    const active = this.store.activeTurns.get(key);
    if (active && (!input.turnId || active.turnId === input.turnId)) {
      this.store.activeTurns.delete(key);
    }
  }

  async findQueuedRequests(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<{ userId: string; idempotencyKey: string }[]> {
    return [...this.store.turnRequests.values()]
      .filter((row) => row.status === QUEUED && isSameTurn(row, input))
      .map((row) => ({ userId: row.userId, idempotencyKey: row.requestId }));
  }

  async findQueuedInConversation(input: {
    projectId: string;
    conversationId: string;
  }): Promise<{ turnId: string; userId: string }[]> {
    return [...this.store.turnRequests.values()]
      .filter(
        (row) =>
          row.status === QUEUED &&
          row.projectId === input.projectId &&
          row.conversationId === input.conversationId,
      )
      .map((row) => ({ turnId: row.turnId, userId: row.userId }));
  }

  async requeueRequest(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
  }): Promise<void> {
    const now = nowInstant().epochMilliseconds;
    const key = this.receiptKey(input);
    const existing = this.store.turnRequests.get(key);
    if (existing) {
      if (existing.turnId === input.turnId && existing.status === PREPARING) queue(existing, now);
      return;
    }
    this.store.turnRequests.set(key, {
      projectId: input.projectId,
      userId: input.userId,
      requestId: input.idempotencyKey,
      conversationId: input.conversationId,
      turnId: input.turnId,
      status: QUEUED,
      leaseOwner: "",
      leaseExpiresAt: now,
    });
  }

  async dropQueuedRequest(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<void> {
    for (const [key, row] of this.store.turnRequests) {
      if (row.status === QUEUED && isSameTurn(row, input)) this.store.turnRequests.delete(key);
    }
  }

  /** Insertion order stands in for `createdAt`: a receipt is never re-inserted once made. */
  private hasOlderQueued(receipt: LangyMemoryTurnRequest): boolean {
    for (const row of this.store.turnRequests.values()) {
      if (row === receipt) return false;
      const sameConversation =
        row.projectId === receipt.projectId && row.conversationId === receipt.conversationId;
      if (sameConversation && row.status === QUEUED) return true;
    }
    return false;
  }

  private receiptKey(input: { projectId: string; userId: string; idempotencyKey: string }): string {
    return `${input.projectId}:${input.userId}:${input.idempotencyKey}`;
  }
}

/** The send's receipt, made or re-leased to this claim; a claim outcome when it cannot be. */
function leaseReceipt({
  turnRequests,
  receiptKey,
  input,
  claimToken,
  leaseExpiresAt,
  now,
}: {
  turnRequests: LangyMemoryStore["turnRequests"];
  receiptKey: string;
  input: ClaimInput;
  claimToken: string;
  leaseExpiresAt: number;
  now: number;
}): LangyMemoryTurnRequest | LangyTurnAdmissionClaim {
  const existing = turnRequests.get(receiptKey);
  if (!existing) {
    const receipt: LangyMemoryTurnRequest = {
      projectId: input.projectId,
      userId: input.userId,
      requestId: input.idempotencyKey,
      conversationId: input.conversationId,
      turnId: input.turnId,
      status: PREPARING,
      leaseOwner: claimToken,
      leaseExpiresAt,
    };
    turnRequests.set(receiptKey, receipt);
    return receipt;
  }
  if (existing.turnId !== input.turnId) return { kind: "mismatch" };
  if (existing.status === COMMITTED) {
    return { kind: "replay", conversationId: existing.conversationId, turnId: existing.turnId };
  }
  if (existing.status !== QUEUED && existing.leaseExpiresAt > now) return { kind: "pending" };
  existing.status = PREPARING;
  existing.leaseOwner = claimToken;
  existing.leaseExpiresAt = leaseExpiresAt;
  return existing;
}

/** Keeps the send's receipt as queued, for the conversation to start once it is its turn. */
function queue(receipt: LangyMemoryTurnRequest, now: number): LangyTurnAdmissionClaim {
  receipt.status = QUEUED;
  receipt.leaseOwner = "";
  receipt.leaseExpiresAt = now;
  return { kind: "queued", conversationId: receipt.conversationId, turnId: receipt.turnId };
}

function isSameTurn(
  row: LangyMemoryTurnRequest,
  input: { projectId: string; conversationId: string; turnId: string },
): boolean {
  return (
    row.projectId === input.projectId &&
    row.conversationId === input.conversationId &&
    row.turnId === input.turnId
  );
}

/** A turn another send holds may be taken once its preparation lapsed or its commit went quiet. */
function isAbandoned(active: LangyMemoryActiveTurn, now: number): boolean {
  if (active.status === PREPARING) return active.leaseExpiresAt <= now;
  if (active.status !== COMMITTED) return false;
  return now - active.updatedAt > COMMITTED_ABANDON_MS;
}

/** The row is still the preparing one this claim leased for this exact turn. */
function matchesClaim(
  row: { conversationId: string; turnId: string; status: string; leaseOwner: string },
  claim: HeldClaim,
): boolean {
  return (
    row.conversationId === claim.conversationId &&
    row.turnId === claim.turnId &&
    row.status === PREPARING &&
    row.leaseOwner === claim.claimToken
  );
}

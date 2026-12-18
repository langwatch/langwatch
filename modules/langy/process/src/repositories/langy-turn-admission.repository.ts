export type LangyTurnAdmissionClaim =
  | {
      kind: "claimed";
      claimToken: string;
      conversationId: string;
      turnId: string;
    }
  | {
      kind: "replay";
      conversationId: string;
      turnId: string;
    }
  | { kind: "pending" }
  /** Another turn holds the conversation; `heldTurnId` names it. */
  | { kind: "busy"; conversationId: string; heldTurnId: string }
  /**
   * Asked with `queueWhenBusy`: the conversation is held, or older posts wait, so the receipt
   * stays as queued. A later claim with the same key and turn takes it up (ADR-232 decision 9).
   */
  | { kind: "queued"; conversationId: string; turnId: string }
  /**
   * The idempotency key exists but was admitted with DIFFERENT content: the
   * derived turn id no longer matches the receipt's. Callers must error —
   * silently replaying the original send would swallow the new content.
   */
  | { kind: "mismatch" };

export abstract class LangyTurnAdmissionRepository {
  abstract claim(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
    /** Keep the receipt as queued instead of refusing, and wait behind older queued posts. */
    queueWhenBusy?: boolean;
    /** The conversation started this queued post as its oldest: it waits for no other post. */
    isOldestQueued?: boolean;
  }): Promise<LangyTurnAdmissionClaim>;

  /** The queued receipt of one turn, as who posted it and under which key; empty when none. */
  abstract findQueuedRequests(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<{ userId: string; idempotencyKey: string }[]>;

  /**
   * Puts a member's post back as queued after its claimed start found the conversation still
   * running, so the conversation can start it later under the same key and turn.
   */
  abstract requeueRequest(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
  }): Promise<void>;

  /** Every post still queued in one conversation, oldest first: what the thread shows waiting. */
  abstract findQueuedInConversation(input: {
    projectId: string;
    conversationId: string;
  }): Promise<{ turnId: string; userId: string }[]>;

  /** Removes a dropped post's queued receipt, so it no longer holds newer posts back. */
  abstract dropQueuedRequest(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<void>;

  abstract commit(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
    claimToken: string;
  }): Promise<void>;

  /** Canonical-event recovery when the request process dies before commit(). */
  abstract confirmAccepted(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<void>;

  abstract abort(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
    claimToken: string;
  }): Promise<void>;

  abstract release(input: {
    projectId: string;
    conversationId: string;
    turnId?: string;
  }): Promise<void>;
}

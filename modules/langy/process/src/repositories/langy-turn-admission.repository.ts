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
  }): Promise<LangyTurnAdmissionClaim>;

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

  /**
   * The idempotency key the turn was admitted under. Throws `langy_turn_request_not_found` when
   * the turn has no receipt.
   */
  abstract getRequestKey(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<string>;

  abstract release(input: {
    projectId: string;
    conversationId: string;
    turnId?: string;
  }): Promise<void>;
}

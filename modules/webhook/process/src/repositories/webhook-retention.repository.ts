import type { Instant } from "@langwatch/time";

/** What replaces a receiver's answer once its text named an erased trace. */
export const ERASED_ANSWER_ERROR = "The receiver's answer was erased";

/**
 * How long the delivery log keeps what, honored identically by both webhook channels (ADR-040
 * §6): the 30-day delivery-attempt prune, the idempotency-receipt expiry sweep, and the erasure
 * of receivers' answers (ADR-217).
 */
export interface WebhookRetentionRepository {
  pruneDeliveries(input?: { now?: Instant }): Promise<number>;
  pruneExpiredIdempotencyReceipts(input?: { now?: Instant }): Promise<number>;
  /**
   * Clears the answer and error of attempts fired since the floor whose text holds one of the
   * ids: a receiver may echo the event it refused. The organisation's endpoints and the project's
   * automations are read; the attempt, its status and its timing stay.
   */
  clearAnswersNaming(input: {
    organizationId: string;
    projectId: string;
    ids: readonly string[];
    firedAtFromMs: number;
  }): Promise<number>;
}

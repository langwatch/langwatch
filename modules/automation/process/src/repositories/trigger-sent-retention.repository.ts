import type { Instant } from "@langwatch/time";

/** TriggerSent rows past retention, deleted across every project by the daily prune. */
export abstract class TriggerSentRetentionRepository {
  /** Deletes at most `limit` expired rows, answering how many; an open incident never goes. */
  abstract deleteExpiredBatch(input: { before: Instant; limit: number }): Promise<number>;
}

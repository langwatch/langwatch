import type {
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";

/** One tallied sum: one organization's batches of one use with one outcome on one UTC day. */
export type PiiRedactionOutcomeTally = PiiRedactionUsageCount;

/** How batches routed to the PII redaction model ended, and their sizes, summed per day. */
export abstract class PiiRedactionOutcomeRepository {
  /**
   * Adds each tally to its day's usage row, and a trace masking one's batches to its day's
   * outcome row, creating each row on the day's first batch.
   */
  abstract addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void>;

  /** Every outcome row of the UTC days from the one `since` falls in to the one before `until`. */
  abstract findTallies(range: {
    since: number;
    until: number;
  }): Promise<PiiRedactionOutcomeCount[]>;

  /** Every usage row of the same UTC days. */
  abstract findUsage(range: { since: number; until: number }): Promise<PiiRedactionUsageCount[]>;
}

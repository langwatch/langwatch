import type { PiiRedactionOutcomeCount } from "@langwatch/data-privacy-contract/pii-redaction-outcomes";

/** One tallied count: one organization's Strict batches with one outcome on one UTC day. */
export type PiiRedactionOutcomeTally = PiiRedactionOutcomeCount;

/** How Strict batches routed to the PII redaction model ended, summed per day. */
export abstract class PiiRedactionOutcomeRepository {
  /** Adds each tally to its day's row, creating the row on the day's first batch. */
  abstract addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void>;

  /** Every row of the UTC days from the one `since` falls in to the one before `until`. */
  abstract findTallies(range: {
    since: number;
    until: number;
  }): Promise<PiiRedactionOutcomeTally[]>;
}

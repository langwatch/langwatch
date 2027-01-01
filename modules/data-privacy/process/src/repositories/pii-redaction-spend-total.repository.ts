import type { StateProjectionStore } from "@langwatch/eventing";

/** One organization's lifetime priced PII redaction spend, as the projection folds it. */
export type PiiRedactionSpendTotalState = Readonly<{
  organizationId: string;
  spentNanoUsd: number;
  /** The newest counted request ids while under the allowance, so a repeat adds nothing. */
  recentRequestIds: readonly string[];
}>;

/**
 * The spend total projection's rows (ADR 002): written by the fold on the spend pipeline, read by
 * the Strict free allowance. One row per organization.
 */
export interface PiiRedactionSpendTotalRepository extends StateProjectionStore<PiiRedactionSpendTotalState> {
  /** Zero for an organization with no priced call folded. */
  findTotal(input: { organizationId: string }): Promise<{ spentNanoUsd: number }>;
}

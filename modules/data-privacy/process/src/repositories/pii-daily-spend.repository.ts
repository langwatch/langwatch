/** One organization's model spend on one UTC day, `2026-12-22`. */
export type PiiSpendDay = Readonly<{ organizationId: string; day: string }>;

/**
 * What the PII redaction model has cost, or may still cost, an organization with `pii.readAround`
 * on one UTC day, in nano-USD. Every call's cost is reserved before it is made (ADR-273).
 */
export abstract class PiiDailySpendRepository {
  /**
   * Adds the amount in one step unless the day would pass `limitNanoUsd`, and says whether it did.
   * Rejects when the count cannot be read or written.
   */
  abstract reserve(
    input: PiiSpendDay & Readonly<{ amountNanoUsd: number; limitNanoUsd: number }>,
  ): Promise<boolean>;

  /** Replaces what a call reserved with what it cost. */
  abstract settle(
    input: PiiSpendDay & Readonly<{ reservedNanoUsd: number; costNanoUsd: number }>,
  ): Promise<void>;
}

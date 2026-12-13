/** One monitor on one UTC day: the counter a daily cap reads (ADR-241). */
export type DailySpendKey = Readonly<{ projectId: string; monitorId: string; day: string }>;

/** What a hold answered: granted, refused at the cap, or no counter for the day yet. */
export type DailySpendHold =
  | Readonly<{ kind: "held"; spentNanoUsd: number; heldNanoUsd: number }>
  | Readonly<{ kind: "refused"; spentNanoUsd: number; heldNanoUsd: number }>
  | Readonly<{ kind: "unseeded" }>;

/**
 * The spend of an online evaluation on one UTC day, shared by every worker.
 * Spec: modules/evaluation/specs/online-evaluation-daily-cap.feature
 */
export interface EvaluationDailySpendRepository {
  /**
   * Drops lapsed holds, then holds the mean cost of the day's calls for `holdId` unless spent
   * plus held reaches the cap or the hold would pass it.
   */
  hold(
    input: DailySpendKey & { holdId: string; capNanoUsd: number; now: number; holdTtlMs: number },
  ): Promise<DailySpendHold>;
  /** Starts the day's counter from what the cost rows hold; a counter already there wins. */
  seed(input: DailySpendKey & { spentNanoUsd: number; calls: number }): Promise<void>;
  /** Drops the hold and adds the cost once per `spendId`; a missing counter adds nothing. */
  settle(
    input: DailySpendKey & { holdId: string; spendId: string; nanoUsd: number },
  ): Promise<void>;
  release(input: DailySpendKey & { holdId: string }): Promise<void>;
  /** Claims the day's one capped fact at this cap: true for the first caller only. */
  claimCappedFact(input: DailySpendKey & { capNanoUsd: number }): Promise<boolean>;
  /** Gives the claim back when the fact could not be recorded. */
  releaseCappedFact(input: DailySpendKey & { capNanoUsd: number }): Promise<void>;
}

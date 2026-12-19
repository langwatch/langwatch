/** One monitor on one UTC day: the counter a daily cap reads (ADR-241). */
export type DailySpendKey = Readonly<{ projectId: string; monitorId: string; day: string }>;

/**
 * What a hold answered: granted, refused, or no counter for the day yet. `exhausted` says the
 * spend alone has no room for the hold; otherwise holds of calls in flight refused it.
 */
export type DailySpendHold =
  | Readonly<{ kind: "held"; spentNanoUsd: number; heldNanoUsd: number }>
  | Readonly<{ kind: "refused"; spentNanoUsd: number; heldNanoUsd: number; exhausted: boolean }>
  | Readonly<{ kind: "unseeded" }>;

/** Input of a hold: who holds, the cost id it settles under, the cap and the clock. */
export type DailySpendHoldInput = DailySpendKey & {
  holdId: string;
  spendId: string;
  capNanoUsd: number;
  now: number;
  holdTtlMs: number;
};

/**
 * What a fixed charge answered: added now, added before under the same `spendId`, refused for
 * want of room, or no counter for the day yet.
 */
export type DailySpendCharge =
  | Readonly<{ kind: "charged" | "counted" | "refused"; spentNanoUsd: number }>
  | Readonly<{ kind: "unseeded" }>;

/** Input of a fixed charge: the cost id it counts under, its amount, the cap and the clock. */
export type DailySpendChargeInput = DailySpendKey & {
  spendId: string;
  nanoUsd: number;
  capNanoUsd: number;
  now: number;
};

/** A seed: the cost rows' total and their ids, read together, so a retry is not counted twice. */
export type DailySpendSeed = DailySpendKey & {
  spentNanoUsd: number;
  calls: number;
  spendIds?: readonly string[];
};

/** One capped fact claim: per cap and monitor revision, pending under its owner until confirmed. */
export type DailySpendFactClaim = DailySpendKey & { claim: string; owner: string };

/**
 * The spend of an online evaluation on one UTC day, shared by every worker.
 * Spec: modules/evaluation/specs/online-evaluation-daily-cap.feature
 */
export interface EvaluationDailySpendRepository {
  /**
   * Drops lapsed holds, then holds the mean cost of the day's calls for `holdId` unless spent
   * plus held reaches the cap or the hold would pass it. A `spendId` already counted is granted
   * with nothing held: its call was paid before.
   */
  hold(input: DailySpendHoldInput): Promise<DailySpendHold>;
  /**
   * Adds a fixed amount once per `spendId` when spent plus live holds plus it stays within the
   * cap (ADR-264). It is spend, not a judge call: the mean a hold takes leaves it out.
   */
  charge(input: DailySpendChargeInput): Promise<DailySpendCharge>;
  /**
   * Starts the day's counter from what the cost rows hold, marking `spendIds` counted and adding
   * the settles that met no counter whose ids it does not hold. A counter already there wins;
   * a seed whose staged ids lapsed throws and writes nothing.
   */
  seed(input: DailySpendSeed): Promise<void>;
  /** Drops the hold and adds the cost once per `spendId`; with no counter it waits for the seed. */
  settle(
    input: DailySpendKey & { holdId: string; spendId: string; nanoUsd: number },
  ): Promise<void>;
  release(input: DailySpendKey & { holdId: string }): Promise<void>;
  /** Claims the capped fact for `pendingTtlMs`: true for the first caller only. */
  claimCappedFact(
    input: DailySpendFactClaim & { now: number; pendingTtlMs: number },
  ): Promise<boolean>;
  /** Keeps the claim for the rest of the day once its fact is recorded. */
  confirmCappedFact(input: DailySpendFactClaim): Promise<void>;
  /** Gives the owner's pending claim back; a confirmed claim or another owner's stays. */
  releaseCappedFact(input: DailySpendFactClaim): Promise<void>;
}

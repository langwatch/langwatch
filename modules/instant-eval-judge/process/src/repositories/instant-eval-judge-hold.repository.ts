/**
 * Short holds a free organization's judge calls take against its dollar, in the store the runs'
 * and queries' holds use (same keys), so each kind counts the others. The judge may not import
 * that module, hence this port.
 */

/** What a hold attempt answered. */
export interface InstantEvalJudgeHoldOutcome {
  /** Whether the amount fit under the limit beside every other live hold of the organization. */
  readonly isReserved: boolean;
  /** What the organization's other live holds came to, beside this one. */
  readonly heldNanoUsd: number;
}

/** The posted total as admission read it, under the store's epoch for it (ADR-174 decision 8). */
export interface InstantEvalJudgePosted {
  readonly nanoUsd: number;
  /** Minted when the store first holds a total; a total the store lost comes back under another. */
  readonly epoch: string;
}

/** The store lost the posted total a checked hold was admitted against: it cannot count since. */
export class InstantEvalJudgePostedTotalLostError extends Error {
  constructor() {
    super("the Instant Evals posted total was lost since the call was admitted");
    this.name = "InstantEvalJudgePostedTotalLostError";
  }
}

export interface InstantEvalJudgeHoldRepository {
  /**
   * Atomically holds `nanoUsd` under `holdId` when it fits beside the other live holds and what
   * posted since `postedSince` (a lost total throws `InstantEvalJudgePostedTotalLostError`).
   * Replaces a held id; `isHeldOnly` writes nothing for an id that holds nothing.
   */
  reserve(input: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
    ttlMs: number;
    postedSince?: InstantEvalJudgePosted | undefined;
    isHeldOnly?: boolean | undefined;
  }): Promise<InstantEvalJudgeHoldOutcome>;
  /** Drops the hold. Releasing one that is not held, or has lapsed, is not an error. */
  release(input: { organizationId: string; holdId: string }): Promise<void>;
  /**
   * What the organization's spend rows have posted so far, a total that only grows, under its
   * epoch (minted here when the store holds none): read before the spend total, so a later
   * reserve counts every row that landed after that read.
   */
  getPosted(input: { organizationId: string }): Promise<InstantEvalJudgePosted>;
  /**
   * A spend row now counts in the total: adds it to the posted total and drops the hold that
   * stood for it, in one step, so no reserve sees neither.
   */
  post(input: {
    organizationId: string;
    nanoUsd: number;
    holdId?: string | undefined;
  }): Promise<void>;
}

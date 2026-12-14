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

export interface InstantEvalJudgeHoldRepository {
  /**
   * Holds `nanoUsd` under `holdId` when the organization's other live holds plus this amount stay
   * within the limit, atomically. A hold under an id already held is replaced, not added, which is
   * how a call settles down to its real charge. Throws when the store cannot be reached.
   */
  reserve(input: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
    ttlMs: number;
  }): Promise<InstantEvalJudgeHoldOutcome>;
  /** Drops the hold. Releasing one that is not held, or has lapsed, is not an error. */
  release(input: { organizationId: string; holdId: string }): Promise<void>;
}

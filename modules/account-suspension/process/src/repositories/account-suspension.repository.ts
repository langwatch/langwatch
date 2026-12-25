import type {
  AccountSuspensionActor,
  AccountSuspensionCounts,
  AccountSuspensionStatus,
  AccountSuspensionStep,
  SharedOrganization,
} from "@langwatch/account-suspension-contract";
import type { Instant } from "@langwatch/time";

/** One suspension as stored: what it changed, so a rerun finishes it and a lift undoes it. */
export type AccountSuspensionRow = Readonly<{
  id: string;
  userId: string;
  status: AccountSuspensionStatus;
  reason: string;
  actor: AccountSuspensionActor;
  failedSteps: readonly AccountSuspensionStep[];
  /** Sweep reruns since the last operator run (ADR-209, decision 13). */
  retries: number;
  counts: AccountSuspensionCounts;
  needsHuman: readonly SharedOrganization[];
  wasDeactivated: boolean;
  disabledOrganizationIds: readonly string[];
  stoppedProjectIds: readonly string[];
  suspendedAt: Instant;
  /** When the last run ended, or a sweep claimed a rerun; null while the first is going. */
  lastRunAt: Instant | null;
  liftedAt: Instant | null;
  liftedByUserId: string | null;
  liftReason: string | null;
  /** The lift attempt that may finish the row; a newer attempt overtakes it (decision 19). */
  liftAttemptId: string | null;
}>;

export type NewAccountSuspension = Pick<
  AccountSuspensionRow,
  "id" | "userId" | "reason" | "actor" | "wasDeactivated" | "counts"
> & { suspendedAt: Instant };

/** The account-suspension module's one table (ADR-209). Every state change is one claim. */
export interface AccountSuspensionRepository {
  /** The open suspension of this person: at most one, by the partial unique index. */
  findOpen(input: { userId: string }): Promise<AccountSuspensionRow[]>;
  /** The one row of this person that is not `lifted`, if any (the unique index). */
  findUnlifted(input: { userId: string }): Promise<AccountSuspensionRow[]>;
  /** The newest suspension of this person, lifted or not. */
  findNewest(input: { userId: string }): Promise<AccountSuspensionRow[]>;
  /** Every suspension of this person, newest first, lifted or not. */
  findForUser(input: { userId: string }): Promise<AccountSuspensionRow[]>;
  findById(input: { id: string }): Promise<AccountSuspensionRow[]>;
  findRecent(input: { limit: number }): Promise<AccountSuspensionRow[]>;
  /**
   * Inserts a `suspending` row ordered after the person's newest, its first run at `suspendedAt`;
   * false while the person has one not `lifted`, or, with `newestId`, when their newest suspension
   * is no longer that one (null: none), in one write.
   */
  createOpen(row: NewAccountSuspension, guard?: { newestId: string | null }): Promise<boolean>;
  /** Adds to what the suspension changed, before the change; never removes an id. */
  recordPrior(input: {
    id: string;
    disabledOrganizationIds?: readonly string[];
    stoppedProjectIds?: readonly string[];
  }): Promise<void>;
  /** Ends a run while the row is still open, with the status and retry count the service chose. */
  finishRun(input: {
    id: string;
    status: Extract<AccountSuspensionStatus, "active" | "suspending" | "failed">;
    counts: AccountSuspensionCounts;
    failedSteps: readonly AccountSuspensionStep[];
    needsHuman: readonly SharedOrganization[];
    retries: number;
    at: Instant;
  }): Promise<boolean>;
  /** `suspending` rows whose last run ended (or which began) before `endedBefore`, oldest first. */
  findStuck(input: { endedBefore: Instant; limit: number }): Promise<AccountSuspensionRow[]>;
  /** Claims one sweep rerun: still `suspending` and quiet since `endedBefore`; stamps `at`. */
  claimRetry(input: { id: string; endedBefore: Instant; at: Instant }): Promise<boolean>;
  /** Open to `lifting`, once, as lift attempt `attemptId`; false when a lift claimed it already. */
  claimLift(input: {
    id: string;
    liftedByUserId: string;
    liftReason: string;
    at: Instant;
    attemptId: string;
  }): Promise<boolean>;
  /** A `lifting` row's newer attempt, overtaking the one before; false once it is `lifted`. */
  beginLiftAttempt(input: { id: string; attemptId: string }): Promise<boolean>;
  /** `lifting` to `lifted`, only for the row's current attempt, once every restore worked. */
  finishLift(input: { id: string; attemptId: string }): Promise<void>;
  /**
   * A lifted row back to `lifting` with no attempt, so only a new one can finish it; false
   * when the person has another row that is not `lifted`, which then owns the account.
   */
  reopenLift(input: { id: string }): Promise<boolean>;
  /** Records that the account was not retired when this suspension began (an older run's write). */
  markFoundActive(input: { id: string }): Promise<void>;
}

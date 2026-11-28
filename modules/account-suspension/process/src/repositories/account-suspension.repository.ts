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
  counts: AccountSuspensionCounts;
  needsHuman: readonly SharedOrganization[];
  wasDeactivated: boolean;
  disabledOrganizationIds: readonly string[];
  stoppedProjectIds: readonly string[];
  suspendedAt: Instant;
  liftedAt: Instant | null;
  liftedByUserId: string | null;
  liftReason: string | null;
}>;

export type NewAccountSuspension = Pick<
  AccountSuspensionRow,
  "id" | "userId" | "reason" | "actor" | "wasDeactivated" | "counts"
> & { suspendedAt: Instant };

/** The account-suspension module's one table (ADR-209). Every state change is one claim. */
export interface AccountSuspensionRepository {
  /** The open suspension of this person: at most one, by the partial unique index. */
  findOpen(input: { userId: string }): Promise<AccountSuspensionRow[]>;
  /** The newest suspension of this person, lifted or not. */
  findNewest(input: { userId: string }): Promise<AccountSuspensionRow[]>;
  findById(input: { id: string }): Promise<AccountSuspensionRow[]>;
  findRecent(input: { limit: number }): Promise<AccountSuspensionRow[]>;
  /** Inserts a `suspending` row; answers false when an open one already exists. */
  createOpen(row: NewAccountSuspension): Promise<boolean>;
  /** Adds to what the suspension changed, before the change; never removes an id. */
  recordPrior(input: {
    id: string;
    disabledOrganizationIds?: readonly string[];
    stoppedProjectIds?: readonly string[];
  }): Promise<void>;
  /** Ends a run while the row is still open: `active` with no failures, else `suspending`. */
  finishRun(input: {
    id: string;
    counts: AccountSuspensionCounts;
    failedSteps: readonly AccountSuspensionStep[];
    needsHuman: readonly SharedOrganization[];
  }): Promise<boolean>;
  /** Open to `lifted`, once; false when it was lifted already. */
  claimLift(input: {
    id: string;
    liftedByUserId: string;
    liftReason: string;
    at: Instant;
  }): Promise<boolean>;
}

import { moduleApi } from "@langwatch/module";

import type {
  AccountSuspensionActor,
  AccountSuspensionBatchResult,
  AccountSuspensionCeremony,
  AccountSuspensionDecided,
  AccountSuspensionDecision,
  AccountSuspensionList,
  AccountSuspensionPreviewList,
  AccountSuspensionSignedDecision,
  AccountUnsuspensionResult,
} from "./account-suspension.ts";

/** Whoever called an `accountSuspension.*` procedure, as the session door resolved them. */
export type AccountSuspensionCaller = Readonly<{
  actor: Readonly<{ type: string; id?: string; impersonatorId?: string }>;
}>;

/**
 * The one operation that suspends an abusive account, and its undo (ADR-209). Peers call
 * `suspend`; the Ops page calls the passkey-signed procedures, which run the same operation.
 */
export interface AccountSuspensionApi {
  /**
   * Retires each person, ends their credentials and stops what runs where only they belong. One
   * result per person, in the order named; a refusal for one does not stop the others.
   */
  suspend(input: {
    userIds: readonly string[];
    reason: string;
    actor: AccountSuspensionActor;
    /** What a passkey signed for each person; a run whose basis changed is refused. */
    signedBases?: readonly { userId: string; basis: string }[];
  }): Promise<AccountSuspensionBatchResult>;
  /**
   * Gives back sign-in and the runners; keys, sessions, CLI logins and triggers stay off. With
   * `suspensionId`, lifts only that suspension: the one the operator signed.
   */
  unsuspend(input: {
    userId: string;
    reason: string;
    operatorUserId: string;
    suspensionId?: string;
  }): Promise<AccountUnsuspensionResult>;
  /** What suspending each person would change, or why it would be refused; changes nothing. */
  previewSuspension(
    input: AccountSuspensionCaller & { userIds: readonly string[] },
  ): Promise<AccountSuspensionPreviewList>;
  /** The Ops page: the newest suspensions, and whether the operator can sign. */
  overview(input: AccountSuspensionCaller): Promise<AccountSuspensionList>;
  /** The ceremony over the hash of the decision and the person's current suspension. */
  decisionOptions(
    input: AccountSuspensionCaller & AccountSuspensionDecision,
  ): Promise<AccountSuspensionCeremony>;
  /** Verifies the passkey over that same hash, then runs the decision. */
  decide(
    input: AccountSuspensionCaller & AccountSuspensionSignedDecision,
  ): Promise<AccountSuspensionDecided>;
}

export const AccountSuspensionApi = moduleApi<AccountSuspensionApi>()("account-suspension");

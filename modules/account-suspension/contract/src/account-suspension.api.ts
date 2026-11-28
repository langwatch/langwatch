import { moduleApi } from "@langwatch/module";

import type {
  AccountSuspensionActor,
  AccountSuspensionCeremony,
  AccountSuspensionDecided,
  AccountSuspensionDecision,
  AccountSuspensionList,
  AccountSuspensionPreview,
  AccountSuspensionResult,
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
  /** Retires the person, ends their credentials and stops what runs where only they belong. */
  suspend(input: {
    userId: string;
    reason: string;
    actor: AccountSuspensionActor;
  }): Promise<AccountSuspensionResult>;
  /** Gives back sign-in and the runners; keys, sessions, CLI logins and triggers stay off. */
  unsuspend(input: {
    userId: string;
    reason: string;
    operatorUserId: string;
  }): Promise<AccountUnsuspensionResult>;
  /** What a suspension of this person would change; changes nothing. */
  previewSuspension(
    input: AccountSuspensionCaller & { userId: string },
  ): Promise<AccountSuspensionPreview>;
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

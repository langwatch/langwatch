/**
 * The account changes that must end credentials: user writes, auth ends what outlives the write.
 * Spec: modules/auth/specs/account-lifecycle.feature.
 */
import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  UserAccountAccessDeniedError,
  UserPlatformOperatorEmailLockedError,
  type UpdateUserEmailInput,
  type UserApi,
  type UserCaller,
  type UserLifecycleChangeInput,
  type UserProfile,
} from "@langwatch/user-contract";

type AccountWrites = Pick<
  UserApi,
  "findById" | "updateEmail" | "deactivate" | "recordDeactivated" | "isOperator"
>;

type CredentialRevokes = Pick<AuthApi, "revokeAllBrowserSessions" | "revokeCliTokens">;

type StandingRecord = Pick<AuthzApi, "recordUserDeactivated">;

export class AccountLifecycleService {
  private readonly users: AccountWrites;
  private readonly credentials: CredentialRevokes;
  private readonly standing: StandingRecord;
  private readonly operatorAddressesFixed: boolean;

  private constructor(parts: {
    users: AccountWrites;
    credentials: CredentialRevokes;
    standing: StandingRecord;
    operatorAddressesFixed: boolean;
  }) {
    this.users = parts.users;
    this.credentials = parts.credentials;
    this.standing = parts.standing;
    this.operatorAddressesFixed = parts.operatorAddressesFixed;
  }

  static create({
    users,
    credentials,
    standing,
    operatorAddressesFixed = true,
  }: {
    users: AccountWrites;
    credentials: CredentialRevokes;
    /** Authz's standing record, told at once so keys stop before the fact is folded (ADR-210). */
    standing: StandingRecord;
    /** Where only staff may operate (the hosted service), an operator's address is fixed. */
    operatorAddressesFixed?: boolean;
  }): AccountLifecycleService {
    return new AccountLifecycleService({ users, credentials, standing, operatorAddressesFixed });
  }

  /**
   * Write, standing, revoke, fact: a refused write revokes nothing; a failed fact leaves access
   * ended. Each step after the write is attempted whatever the one before did, then the first
   * failure is thrown, so a cached session left behind never holds back what keys stop on.
   */
  async deactivate(input: UserLifecycleChangeInput): Promise<UserProfile> {
    const user = await this.users.deactivate(input);
    const [standing] = await Promise.allSettled([this.recordStanding({ user })]);
    const [sessions] = await Promise.allSettled([
      this.credentials.revokeAllBrowserSessions({ userId: input.id }),
    ]);
    const [cliTokens] = await Promise.allSettled([
      this.credentials.revokeCliTokens({ userId: input.id }),
    ]);
    await this.users.recordDeactivated(input);
    for (const outcome of [standing, sessions, cliTokens]) {
      if (outcome.status === "rejected") throw outcome.reason;
    }

    return user;
  }

  /** The stamp user stored, so the fact folded later repeats this write and orders after it. */
  private async recordStanding({ user }: { user: UserProfile }): Promise<void> {
    if (!user.deactivatedAt) return;
    await this.standing.recordUserDeactivated({
      userId: user.id,
      occurredAt: user.deactivatedAt.getTime(),
    });
  }

  /** Retiring someone else may revoke an operator, so it is never done while impersonating. */
  async deactivateAsCaller({
    userId,
    caller,
  }: {
    userId: string;
    caller: UserCaller;
  }): Promise<void> {
    const isOthers = userId !== caller.id;
    if (
      isOthers &&
      (caller.impersonated || !(await this.users.isOperator({ userId: caller.operatorId })))
    ) {
      throw new UserAccountAccessDeniedError();
    }

    await this.deactivate({ id: userId, actor: { type: "user", id: caller.operatorId } });
  }

  /**
   * Sessions cache the address (invite accept compares it), so a real change ends them all. Where
   * only staff operate, an operator's address never changes: the grant checked it against the rule.
   */
  async changeEmail(input: UpdateUserEmailInput): Promise<UserProfile> {
    const before = await this.users.findById({ id: input.id });
    const changes = (before?.email ?? "").toLowerCase() !== input.email.trim().toLowerCase();
    if (
      changes &&
      this.operatorAddressesFixed &&
      (await this.users.isOperator({ userId: input.id }))
    ) {
      throw new UserPlatformOperatorEmailLockedError(input.id);
    }
    const updated = await this.users.updateEmail(input);
    if (changes) await this.credentials.revokeAllBrowserSessions({ userId: input.id });

    return updated;
  }
}

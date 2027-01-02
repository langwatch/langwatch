import type { LedgerActor } from "@langwatch/authorization";
import { generate } from "@langwatch/ksuid";
import { inboxOf } from "@langwatch/organization-contract";
import { nowInstant, Temporal, toDate, type Instant } from "@langwatch/time";
import {
  EmailAlreadyRegisteredError,
  createdUserSchema,
  userAccountInfoSchema,
  userFullProfileSchema,
  userPasskeyNudgeStatusSchema,
  userAccountOnDomainSchema,
  userProfileSchema,
  userTourPreferenceSchema,
  UserNotFoundError,
  UserSuspendedError,
  USER_ACCOUNT_KSUID_RESOURCE,
  USER_KSUID_RESOURCE,
  type AdoptUnconfirmedAccountOutcome,
  type CreateUserInput,
  type EmailConfirmationOutcome,
  type ProofAdoption,
  type CreatedUser,
  type SetFirstUserPasswordResult,
  type UserAccountInfo,
  type UserFullProfile,
  type UserPasskeyNudgeStatus,
  type UserProfile,
  type UserNotificationChoice,
  type UserNotificationTopic,
  type UserTourPreference,
  type UserCodeAccessPreference,
  type UserAccountOnDomain,
  type UserEmailVerificationPosition,
  type UserUsageCount,
  type InboxHolder,
} from "@langwatch/user-contract";

import { createdByOf } from "../../rules/user-created-by.rules.ts";
import type {
  CreateCredentialUserRow,
  CreatedCredentialUser,
  CreatePasskeyUserRow,
  PasswordHolderRow,
  SetFirstUserPasswordRow,
  UserAddressReplacement,
  UserAddressRow,
  UserBackfillRow,
  UserDeactivationOutcome,
  UserEmailVerificationRow,
  UserRepository,
  StoredProfileChange,
  FederatedProof,
} from "../user.repository.ts";
import { type MemoryUserDatabase, type MemoryUserRow } from "./memory.user.database.ts";

/** better-auth's own provider name for an email-and-password sign-in method. */
const CREDENTIAL_PROVIDER = "credential";

/** Change time first, then id in code-unit order, as the keyset reads them. */
function comparePositions(
  a: UserEmailVerificationPosition,
  b: UserEmailVerificationPosition,
): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  if (a.userId === b.userId) return 0;
  return a.userId < b.userId ? -1 : 1;
}

/**
 * The Prisma user repository's observable behaviour over a map: same
 * profiles through the same contract schemas, same "already_set" refusal
 * on a second first-password, same absence for a user nobody created.
 */
export class MemoryUserRepository implements UserRepository {
  #database: MemoryUserDatabase;

  private constructor(database: MemoryUserDatabase) {
    this.#database = database;
  }

  static create(input: Readonly<{ database: MemoryUserDatabase }>): MemoryUserRepository {
    return new MemoryUserRepository(input.database);
  }

  async countUsage(): Promise<UserUsageCount> {
    return { emailDomains: domainCounts(this.#database.rows()) };
  }

  async countUsageAmong({ userIds }: { userIds: readonly string[] }): Promise<UserUsageCount> {
    const among = new Set(userIds);
    return { emailDomains: domainCounts(this.#database.rows().filter((row) => among.has(row.id))) };
  }

  async findSignedInSince({
    userIds,
    since,
  }: {
    userIds: readonly string[];
    since: number;
  }): Promise<string[]> {
    const among = new Set(userIds);
    return this.#database
      .rows()
      .filter(
        (row) =>
          among.has(row.id) &&
          row.lastLoginAt !== null &&
          row.lastLoginAt.epochMilliseconds >= since,
      )
      .map((row) => row.id);
  }

  async hasAccountOnDomain(domain: string): Promise<boolean> {
    return this.#database
      .rows()
      .some((row) => row.email?.trim().toLowerCase().split("@")[1] === domain);
  }

  async findCreatedSince({
    since,
    limit,
  }: {
    since: number;
    limit: number;
  }): Promise<UserProfile[]> {
    return this.#database
      .rows()
      .filter((row) => row.createdAt.epochMilliseconds >= since)
      .toReversed()
      .toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)
      .slice(0, limit)
      .map((row) => userProfileSchema.parse(profileOf(row)));
  }

  /** Ordered as Postgres orders it: change time, then id. */
  async findEmailVerifications({
    after,
    upTo,
    limit,
    userIds,
  }: {
    after?: UserEmailVerificationPosition;
    upTo: number;
    limit: number;
    userIds?: readonly string[];
  }): Promise<UserEmailVerificationRow[]> {
    const wanted = userIds ? new Set(userIds) : undefined;
    const positionOf = (row: MemoryUserRow) => ({
      updatedAt: row.updatedAt.epochMilliseconds,
      userId: row.id,
    });
    return this.#database
      .rows()
      .filter(
        (row) =>
          row.deactivatedAt === null &&
          row.updatedAt.epochMilliseconds <= upTo &&
          (!wanted || wanted.has(row.id)) &&
          (!after || comparePositions(positionOf(row), after) > 0),
      )
      .toSorted((a, b) => comparePositions(positionOf(a), positionOf(b)))
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        updatedAt: row.updatedAt.epochMilliseconds,
        emailVerified: row.emailVerified,
        providers: this.#database.accountsOf(row.id).map(({ provider }) => provider),
      }));
  }

  async findAccountsOnDomain({
    domains,
    limit,
  }: {
    domains: readonly string[];
    limit: number;
  }): Promise<UserAccountOnDomain[]> {
    const suffixes = domains.flatMap((domain) => [`@${domain}`, `.${domain}`]);
    return this.#database
      .rows()
      .filter((row) => {
        const email = row.email?.toLowerCase() ?? "";
        return suffixes.some((suffix) => email.endsWith(suffix));
      })
      .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds)
      .slice(0, limit)
      .map((row) =>
        userAccountOnDomainSchema.parse({ id: row.id, createdAt: toDate(row.createdAt) }),
      );
  }

  async hasAnyAccount(): Promise<boolean> {
    return this.#database.rows().length > 0;
  }

  async findFirstCreatedId(): Promise<string | null> {
    const [oldest] = this.#database
      .rows()
      .toSorted(
        (a, b) =>
          a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds ||
          Number(a.id > b.id) - Number(a.id < b.id),
      );
    if (!oldest) return null;
    const erasedFirst = this.#database
      .erasedAccountsCreatedAt()
      .some((createdAt) => createdAt.epochMilliseconds <= oldest.createdAt.epochMilliseconds);
    return erasedFirst ? null : oldest.id;
  }

  async findBackfillPage({
    afterId,
    limit,
  }: {
    afterId: string | null;
    limit: number;
  }): Promise<UserBackfillRow[]> {
    return this.#database
      .rows()
      .filter((row) => afterId === null || row.id > afterId)
      .toSorted((a, b) => Number(a.id > b.id) - Number(a.id < b.id))
      .slice(0, limit)
      .map((row) => ({ id: row.id, createdAt: row.createdAt, deactivatedAt: row.deactivatedAt }));
  }

  async findMixedCaseAddressPage({
    afterId,
    limit,
  }: {
    afterId: string | null;
    limit: number;
  }): Promise<UserAddressRow[]> {
    return this.#database
      .rows()
      .filter((row) => afterId === null || row.id > afterId)
      .toSorted((a, b) => Number(a.id > b.id) - Number(a.id < b.id))
      .flatMap(({ id, email }) =>
        email === null || email === email.toLowerCase() ? [] : [{ id, email }],
      )
      .slice(0, limit);
  }

  async replaceAddress({
    id,
    from,
    to,
  }: {
    id: string;
    from: string;
    to: string;
  }): Promise<UserAddressReplacement> {
    const [row] = this.#database.usersById([id]);
    if (!row || row.email !== from) return "changed";
    if (this.#database.usersWithEmail(to).some((other) => other.id !== id)) return "taken";
    this.#database.writeUser({ ...row, email: to, updatedAt: nowInstant() });
    return "replaced";
  }

  async findProfiles(userIds: string[]): Promise<UserFullProfile[]> {
    if (userIds.length === 0) return [];

    return this.#database.usersById(userIds).map((row) => userFullProfileSchema.parse(fullOf(row)));
  }

  async findById(id: string): Promise<UserProfile | null> {
    const [row] = this.#database.usersById([id]);

    return row ? userProfileSchema.parse(profileOf(row)) : null;
  }

  async searchProfiles({ query, limit }: { query: string; limit: number }): Promise<UserProfile[]> {
    const needle = query.toLowerCase();

    return this.#database
      .rows()
      .filter((row) =>
        [row.id, row.name, row.email].some((value) => value?.toLowerCase().includes(needle)),
      )
      .toSorted(
        (left, right) =>
          (left.email ?? "").localeCompare(right.email ?? "") || left.id.localeCompare(right.id),
      )
      .slice(0, limit)
      .map((row) => userProfileSchema.parse(profileOf(row)));
  }

  async findByEmail(email: string): Promise<UserProfile[]> {
    return this.#database
      .usersWithEmail(email)
      .map((row) => userProfileSchema.parse(profileOf(row)));
  }

  async findInboxHolders(input: Readonly<{ inbox: string }>): Promise<InboxHolder[]> {
    return this.#database
      .rows()
      .toSorted(
        (a, b) =>
          a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds || a.id.localeCompare(b.id),
      )
      .flatMap((row) => {
        if (row.email === null) return [];
        const held = inboxOf({ email: row.email });
        return held.kind === "inbox" && held.inbox === input.inbox
          ? [{ userId: row.id, email: row.email, createdBy: row.createdBy ?? null }]
          : [];
      });
  }

  async findByEmailAnyCase(email: string): Promise<UserProfile[]> {
    const wanted = email.toLowerCase();

    return this.#database
      .rows()
      .filter((row) => row.email?.toLowerCase() === wanted)
      .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds)
      .map((row) => userProfileSchema.parse(profileOf(row)));
  }

  async create(input: CreateUserInput): Promise<UserProfile> {
    if (this.#database.usersWithEmail(input.email).length > 0) {
      throw new EmailAlreadyRegisteredError();
    }
    const row = this.#insertUser({
      name: input.name,
      email: input.email,
      emailVerified: input.addressConfirmed === true,
      createdBy: input.actor ? createdByOf({ actor: input.actor }) : null,
    });
    await this.#appendMintFacts({ row, actor: input.actor });

    return userProfileSchema.parse(profileOf(row));
  }

  async appendCreatedFact(id: string): Promise<void> {
    await this.#appendMintFacts({ row: this.#require(id) });
  }

  async createCredentialUser(input: CreateCredentialUserRow): Promise<CreatedCredentialUser> {
    const row = this.#insertUser({
      name: input.name,
      email: input.email,
      emailVerified: input.emailVerified,
    });
    const accountId = this.#insertCredentialAccount({
      userId: row.id,
      issuer: input.issuer,
      password: input.passwordHash,
    });
    const accountCreatedAtMs = nowInstant().epochMilliseconds;
    await this.#appendMintFacts({
      row,
      ...(input.selfRegistered
        ? { registration: { accountId, createdAtMs: accountCreatedAtMs, email: input.email } }
        : {}),
    });

    return { ...createdUserSchema.parse({ id: row.id }), accountId, accountCreatedAtMs };
  }

  async createPasskeyUser(input: CreatePasskeyUserRow): Promise<CreatedUser> {
    const row = this.#insertUser({
      name: null,
      email: input.email,
      emailVerified: input.emailVerified,
    });
    this.#insertCredentialAccount({ userId: row.id, issuer: input.issuer, password: null });
    await this.#appendMintFacts({ row });

    return createdUserSchema.parse({ id: row.id });
  }

  async hasPassword(id: string): Promise<boolean> {
    const account = this.#credentialAccount(id);

    return account ? account.password !== null : false;
  }

  async findPasswordHolders({
    emails,
  }: {
    emails: readonly string[] | null;
  }): Promise<PasswordHolderRow[]> {
    const wanted = emails === null ? null : new Set(emails.map((email) => email.toLowerCase()));
    return this.#database
      .rows()
      .filter((row) =>
        wanted === null ? true : row.email !== null && wanted.has(row.email.toLowerCase()),
      )
      .filter((row) => Boolean(this.#credentialAccount(row.id)?.password))
      .map((row) => ({
        id: row.id,
        email: row.email,
        passwordResetRequiredAt: row.passwordResetRequiredAt ?? null,
      }))
      .toSorted((a, b) => a.id.localeCompare(b.id));
  }

  async markPasswordResetRequired({
    ids,
    at,
  }: {
    ids: readonly string[];
    at: Instant;
  }): Promise<number> {
    const unmarked = this.#database.usersById(ids).filter((row) => !row.passwordResetRequiredAt);
    for (const row of unmarked) this.#database.writeUser({ ...row, passwordResetRequiredAt: at });
    return unmarked.length;
  }

  async setFirstPassword(input: SetFirstUserPasswordRow): Promise<SetFirstUserPasswordResult> {
    const account = this.#credentialAccount(input.id);
    if (account?.password) return "already_set";

    if (account) {
      this.#database.writeAccount({ ...account, password: input.passwordHash });

      return "set";
    }

    this.#insertCredentialAccount({
      userId: input.id,
      issuer: input.issuer,
      password: input.passwordHash,
    });

    return "set";
  }

  async adoptUnconfirmed(input: { id: string }): Promise<AdoptUnconfirmedAccountOutcome> {
    const row = this.#database.usersById([input.id])[0];
    if (!row) return "no_account";
    if (row.emailVerified) return "already_confirmed";
    if (row.lastLoginAt) return "signed_in";

    for (const account of this.#database.accountsOf(input.id)) {
      this.#database.deleteAccount(account.id);
    }
    this.#database.deletePasskeysOf(input.id);
    this.#database.writeUser({ ...row, emailVerified: true, signupConfirmationPending: false });

    return "adopted";
  }

  async markEmailConfirmed({
    id,
    email,
  }: {
    id: string;
    email: string;
  }): Promise<EmailConfirmationOutcome> {
    const [row] = this.#database.usersById([id]);
    if (!row || row.email?.toLowerCase() !== email.toLowerCase()) return "not_held";
    if (row.emailVerified) return "already_confirmed";
    this.#database.writeUser({
      ...row,
      emailVerified: true,
      signupConfirmationPending: false,
      updatedAt: nowInstant(),
    });

    return "confirmed";
  }

  async adoptByPasswordReset({ id, email }: { id: string; email: string }): Promise<ProofAdoption> {
    return this.#adoptByProof({
      id,
      email,
      keeps: (account) => account.provider === CREDENTIAL_PROVIDER,
    });
  }

  async adoptByFederatedSignIn({
    id,
    email,
    vouchedBy,
    vouchingLinkWritten,
  }: {
    id: string;
    email: string;
    vouchedBy: FederatedProof;
    vouchingLinkWritten: boolean;
  }): Promise<ProofAdoption> {
    return this.#adoptByProof({
      id,
      email,
      keptMustExist: vouchingLinkWritten,
      keeps: (account) =>
        account.provider === vouchedBy.provider &&
        account.providerAccountId === vouchedBy.providerAccountId,
    });
  }

  async countFederatedAdoptionDrops({
    id,
    email,
    vouchedBy,
  }: {
    id: string;
    email: string;
    vouchedBy: FederatedProof;
  }): Promise<number> {
    const [row] = this.#database.usersById([id]);
    if (!row || row.email?.toLowerCase() !== email.toLowerCase() || row.emailVerified) return 0;
    const accounts = this.#database
      .accountsOf(id)
      .filter(
        (account) =>
          account.provider !== vouchedBy.provider ||
          account.providerAccountId !== vouchedBy.providerAccountId,
      );

    return accounts.length + this.#database.passkeyCount(id) + this.#database.twoFactorCount(id);
  }

  /** Drops each account `keeps` refuses, every passkey and two-step enrolment; confirms nothing. */
  #adoptByProof({
    id,
    email,
    keeps,
    keptMustExist = false,
  }: {
    id: string;
    email: string;
    keeps: (account: { provider: string; providerAccountId: string }) => boolean;
    keptMustExist?: boolean;
  }): ProofAdoption {
    const [row] = this.#database.usersById([id]);
    if (!row || row.email?.toLowerCase() !== email.toLowerCase()) {
      return { outcome: "not_held", droppedWaysIn: 0, removedAccountIds: [] };
    }
    if (keptMustExist && !this.#database.accountsOf(id).some(keeps))
      return { outcome: "link_gone", droppedWaysIn: 0, removedAccountIds: [] };
    if (row.emailVerified)
      return { outcome: "already_confirmed", droppedWaysIn: 0, removedAccountIds: [] };

    const dropped = this.#database.accountsOf(id).filter((account) => !keeps(account));
    for (const account of dropped) this.#database.deleteAccount(account.id);
    const passkeys = this.#database.passkeyCount(id);
    const twoFactors = this.#database.twoFactorCount(id);
    this.#database.deletePasskeysOf(id);
    this.#database.deleteTwoFactorsOf(id);
    this.#database.writeUser({ ...row, twoFactorEnabled: false, updatedAt: nowInstant() });

    return {
      outcome: "adopted",
      droppedWaysIn: dropped.length + passkeys + twoFactors,
      removedAccountIds: dropped.map((account) => account.id),
    };
  }

  async findPasskeyNudgeStatus(id: string): Promise<UserPasskeyNudgeStatus> {
    const [user] = this.#database.usersById([id]);
    const dismissedAt = user?.passkeyNudgeDismissedAt ?? null;

    return userPasskeyNudgeStatusSchema.parse({
      hasPasskey: this.#database.passkeyCount(id) > 0,
      twoStepEnabled: user?.twoFactorEnabled ?? false,
      dismissedAt: dismissedAt ? toDate(dismissedAt) : null,
      accountCreatedAt: toDate(user?.createdAt ?? Temporal.Instant.fromEpochMilliseconds(0)),
    });
  }

  async setPasskeyNudgeDismissedAt(input: { id: string; dismissedAt: Instant }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({ ...row, passkeyNudgeDismissedAt: input.dismissedAt });
  }

  async findJoinOfferDismissedDomains(id: string): Promise<string[]> {
    return [...(this.#database.usersById([id])[0]?.joinOfferDismissedDomains ?? [])];
  }

  async addJoinOfferDismissedDomain(input: { id: string; domain: string }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({
      ...row,
      joinOfferDismissedDomains: [...row.joinOfferDismissedDomains, input.domain],
    });
  }

  async findDismissedTours(id: string): Promise<string[]> {
    return [...(this.#database.usersById([id])[0]?.dismissedTours ?? [])];
  }

  async addDismissedTour(input: { id: string; tour: string }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({
      ...row,
      dismissedTours: [...(row.dismissedTours ?? []), input.tour],
    });
  }

  async updateProfile(input: StoredProfileChange): Promise<UserProfile> {
    const row = this.#require(input.id);
    const updated: MemoryUserRow = {
      ...row,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.email === undefined ? {} : { email: input.email }),
      ...(input.emailVerified === undefined ? {} : { emailVerified: input.emailVerified }),
      updatedAt: nowInstant(),
    };
    this.#database.writeUser(updated);

    return userProfileSchema.parse(profileOf(updated));
  }

  async findAccountInfo(id: string): Promise<UserAccountInfo | null> {
    const [row] = this.#database.usersById([id]);

    return row ? userAccountInfoSchema.parse({ createdAt: toDate(row.createdAt) }) : null;
  }

  async getLangyCodeAccessPreference(id: string): Promise<UserCodeAccessPreference> {
    const row = this.#require(id);

    return { preference: row.langyCodeAccessPreference === "github" ? "github" : null };
  }

  async setLangyCodeAccessPreference(id: string, preference: "github" | null): Promise<void> {
    const row = this.#require(id);
    this.#database.writeUser({ ...row, langyCodeAccessPreference: preference });
  }

  async findTraceExplorerTourPreference(id: string): Promise<UserTourPreference> {
    const row = this.#require(id);

    return userTourPreferenceSchema.parse({
      dismissed: row.tracesExplorerTourDismissedAt !== null,
      dismissedAt: row.tracesExplorerTourDismissedAt
        ? toDate(row.tracesExplorerTourDismissedAt)
        : null,
    });
  }

  async setTraceExplorerTourDismissedAt(input: {
    id: string;
    dismissedAt: Instant;
  }): Promise<UserTourPreference> {
    const row = this.#require(input.id);
    this.#database.writeUser({
      ...row,
      tracesExplorerTourDismissedAt: input.dismissedAt,
    });

    return userTourPreferenceSchema.parse({
      dismissed: true,
      dismissedAt: toDate(input.dismissedAt),
    });
  }

  async findNotificationPreferences(id: string): Promise<Record<string, UserNotificationChoice>> {
    return { ...this.#require(id).notificationPreferences };
  }

  async setNotificationPreference(input: {
    id: string;
    topic: UserNotificationTopic;
    choice: UserNotificationChoice;
  }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({
      ...row,
      notificationPreferences: { ...row.notificationPreferences, [input.topic]: input.choice },
    });
  }

  async setLastLoginAt(input: { id: string; lastLoginAt: Instant }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({ ...row, lastLoginAt: input.lastLoginAt });
  }

  async findLastHomePath(id: string): Promise<string | null> {
    return this.#database.usersById([id])[0]?.lastHomePath ?? null;
  }

  async setLastHomePath(input: { id: string; path: string | null }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({ ...row, lastHomePath: input.path });
  }

  async readClock(): Promise<Instant> {
    return nowInstant();
  }

  async deactivateWhileOthersActive(input: {
    id: string;
    deactivatedAt: Instant;
    others: readonly string[];
  }): Promise<UserDeactivationOutcome> {
    const active = this.#database.usersById(input.others).filter((row) => !row.deactivatedAt);
    if (active.length === 0) return { outcome: "none_active" };

    return {
      outcome: "deactivated",
      user: await this.setDeactivatedAt({ id: input.id, deactivatedAt: input.deactivatedAt }),
    };
  }

  async setDeactivatedAt(input: {
    id: string;
    deactivatedAt: Instant | null;
  }): Promise<UserProfile> {
    const row = this.#require(input.id);
    const updated: MemoryUserRow = {
      ...row,
      deactivatedAt: input.deactivatedAt,
    };
    this.#database.writeUser(updated);

    return userProfileSchema.parse(profileOf(updated));
  }

  async holdForSuspension(input: {
    id: string;
    suspensionId: string;
    heldAt: Instant;
    from?: string;
  }): Promise<void> {
    const row = this.#require(input.id);
    if (input.from !== undefined && (row.suspensionHeldBy ?? null) !== input.from) return;
    this.#database.writeUser({
      ...row,
      suspensionHeldAt: row.suspensionHeldAt ?? input.heldAt,
      suspensionHeldBy: input.suspensionId,
    });
  }

  async releaseSuspensionHold(input: { id: string; suspensionId: string }): Promise<void> {
    const row = this.#require(input.id);
    const owner = row.suspensionHeldBy ?? null;
    if (owner !== null && owner !== input.suspensionId) return;
    this.#database.writeUser({ ...row, suspensionHeldAt: null, suspensionHeldBy: null });
  }

  async reactivateUnlessHeld(input: { id: string }): Promise<UserProfile> {
    const row = this.#require(input.id);
    if ((row.suspensionHeldAt ?? null) !== null) throw new UserSuspendedError(input.id);
    return this.setDeactivatedAt({ id: input.id, deactivatedAt: null });
  }

  async isSuspensionHeld(id: string): Promise<boolean> {
    return (this.#database.usersById([id])[0]?.suspensionHeldAt ?? null) !== null;
  }

  async setAvatar(input: { id: string; image: string | null }): Promise<void> {
    const row = this.#require(input.id);
    this.#database.writeUser({ ...row, image: input.image });
  }

  #require(id: string): MemoryUserRow {
    const [row] = this.#database.usersById([id]);
    if (!row) throw new UserNotFoundError(id);

    return row;
  }

  #credentialAccount(userId: string) {
    return this.#database
      .accountsOf(userId)
      .find((account) => account.provider === CREDENTIAL_PROVIDER);
  }

  /** As the Prisma twin's transaction: the created fact, and registered for a self-sign-up. */
  async #appendMintFacts({
    row,
    registration,
    actor,
  }: {
    row: MemoryUserRow;
    registration?: { accountId: string; createdAtMs: number; email: string };
    actor?: LedgerActor;
  }): Promise<void> {
    const fact = {
      tenantId: row.id,
      userId: row.id,
      occurredAt: row.createdAt.epochMilliseconds,
      ...(actor ? { actor } : {}),
    };
    await this.#database.appendFacts({
      userId: row.id,
      intents: [
        { type: "recordCreated", data: fact },
        ...(registration
          ? [{ type: "recordRegistered" as const, data: { ...fact, ...registration } }]
          : []),
      ],
    });
  }

  #insertUser(input: {
    name: string | null;
    email: string;
    emailVerified: boolean;
    createdBy?: string | null;
  }): MemoryUserRow {
    const stamp = nowInstant();
    const row: MemoryUserRow = {
      id: generate(USER_KSUID_RESOURCE).toString(),
      name: input.name,
      email: input.email,
      emailVerified: input.emailVerified,
      image: null,
      pendingSsoSetup: false,
      createdAt: stamp,
      updatedAt: stamp,
      lastLoginAt: null,
      deactivatedAt: null,
      lastHomePath: null,
      tracesExplorerTourDismissedAt: null,
      passkeyNudgeDismissedAt: null,
      twoFactorEnabled: false,
      joinOfferDismissedDomains: [],
      notificationPreferences: {},
      createdBy: input.createdBy ?? null,
    };
    this.#database.writeUser(row);

    return row;
  }

  #insertCredentialAccount(input: {
    userId: string;
    issuer: string;
    password: string | null;
  }): string {
    const id = generate(USER_ACCOUNT_KSUID_RESOURCE).toString();
    this.#database.writeAccount({
      id,
      userId: input.userId,
      type: CREDENTIAL_PROVIDER,
      provider: CREDENTIAL_PROVIDER,
      issuer: input.issuer,
      providerAccountId: input.userId,
      password: input.password,
    });
    return id;
  }
}

function profileOf(row: MemoryUserRow): UserProfile {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    image: row.image,
    pendingSsoSetup: row.pendingSsoSetup,
    createdAt: toDate(row.createdAt),
    updatedAt: toDate(row.updatedAt),
    lastLoginAt: row.lastLoginAt ? toDate(row.lastLoginAt) : null,
    deactivatedAt: row.deactivatedAt ? toDate(row.deactivatedAt) : null,
  };
}

function fullOf(row: MemoryUserRow): UserFullProfile {
  return {
    ...profileOf(row),
    lastHomePath: row.lastHomePath,
    tracesExplorerTourDismissedAt: row.tracesExplorerTourDismissedAt
      ? toDate(row.tracesExplorerTourDismissedAt)
      : null,
  };
}

function domainCounts(rows: readonly MemoryUserRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const domain = row.email?.trim().toLowerCase().split("@")[1];
    if (domain) counts[domain] = (counts[domain] ?? 0) + 1;
  }
  return counts;
}

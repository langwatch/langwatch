import type { Instant } from "@langwatch/time";
import type {
  AdoptByFederatedSignInInput,
  AdoptUnconfirmedAccountOutcome,
  CreateUserInput,
  CreateCredentialUserInput,
  CreatePasskeyUserInput,
  CreatedUser,
  EmailConfirmationOutcome,
  ProofAdoption,
  SetFirstUserPasswordInput,
  SetFirstUserPasswordResult,
  UpdateUserEmailInput,
  UpdateUserProfileInput,
  UserAccountInfo,
  UserFullProfile,
  UserPasskeyNudgeStatus,
  UserProfile,
  UserNotificationChoice,
  UserNotificationTopic,
  UserTourPreference,
  UserCodeAccessPreference,
  UserAccountOnDomain,
  UserEmailVerificationPosition,
  UserUsageCount,
  InboxHolder,
} from "@langwatch/user-contract";

/** The link a single sign-on vouched through, which its adoption keeps. */
export type FederatedProof = AdoptByFederatedSignInInput["vouchedBy"];

/**
 * The issuer a credential account row is stored under — it travels with the
 * write rather than being held by the repository, since a repository is
 * built from the connection alone; the app carries it to the three writes that mint a row.
 */
type UserCredentialIssuer = Readonly<{ issuer: string }>;

/** Whether a mailbox proof already confirmed the address, so the account is born confirmed. */
type UserAddressConfirmation = Readonly<{ emailVerified: boolean }>;

/** A credential user and the row it signs in with: identity states its identifier against it. */
export type CreatedCredentialUser = CreatedUser & { accountId: string; accountCreatedAtMs: number };

/** A sign-up the person made themselves: its registered fact commits with the account. */
type UserSelfRegistration = Readonly<{ selfRegistered?: boolean }>;

export type CreateCredentialUserRow = CreateCredentialUserInput &
  UserCredentialIssuer &
  UserAddressConfirmation &
  UserSelfRegistration;
export type CreatePasskeyUserRow = CreatePasskeyUserInput &
  UserCredentialIssuer &
  UserAddressConfirmation;
export type SetFirstUserPasswordRow = SetFirstUserPasswordInput & UserCredentialIssuer;

export type UserDeactivationOutcome =
  | Readonly<{ outcome: "deactivated"; user: UserProfile }>
  | Readonly<{ outcome: "none_active" }>;

/** An active account's confirmation flag and linked providers, as nurturing's sync reads it. */
export type UserEmailVerificationRow = Readonly<{
  id: string;
  updatedAt: number;
  emailVerified: boolean;
  providers: readonly string[];
}>;

/** An account as the lifecycle-fact step reads it: its id, creation and deactivation times. */
export type UserBackfillRow = Readonly<{
  id: string;
  createdAt: Instant;
  deactivatedAt: Instant | null;
}>;

/** An account's stored address, as user's address step reads and rewrites it. */
export type UserAddressRow = Readonly<{ id: string; email: string }>;

/** A guarded address rewrite: written, the row moved on meanwhile, or another account holds it. */
export type UserAddressReplacement = "replaced" | "changed" | "taken";

/**
 * Persistence owned by User. It never crosses the feature boundary. Every mint commits user's
 * created fact (and a self-registration its registered fact) to the fact outbox with the row.
 */
/** A name change, an address change, or both; a new address carries its cleared verification. */
export type StoredProfileChange = UpdateUserProfileInput &
  Partial<Pick<UpdateUserEmailInput, "email">> &
  Partial<Pick<UserProfile, "emailVerified">>;

/** A user holding a credential password, and whether it is already marked for a reset. */
export type PasswordHolderRow = Readonly<{
  id: string;
  email: string | null;
  passwordResetRequiredAt: Instant | null;
}>;

export interface UserRepository {
  findProfiles(userIds: string[]): Promise<UserFullProfile[]>;
  findById(id: string): Promise<UserProfile | null>;
  /** Accounts whose id, name or address holds the query, case aside, by address. */
  searchProfiles(input: { query: string; limit: number }): Promise<UserProfile[]>;
  /** The account holding exactly this address; addresses are stored lower-cased. */
  findByEmail(email: string): Promise<UserProfile[]>;
  /** Every account on this address, case aside, oldest first: rows stored before lower-casing. */
  findByEmailAnyCase(email: string): Promise<UserProfile[]>;
  /** Accounts stored under any spelling of one inbox (`inboxOf`), oldest first. */
  findInboxHolders(input: Readonly<{ inbox: string }>): Promise<InboxHolder[]>;
  create(input: CreateUserInput): Promise<UserProfile>;
  /** The created fact for a row written outside these mints, stamped with its stored creation. */
  appendCreatedFact(id: string): Promise<void>;
  createCredentialUser(input: CreateCredentialUserRow): Promise<CreatedCredentialUser>;
  createPasskeyUser(input: CreatePasskeyUserRow): Promise<CreatedUser>;
  hasPassword(id: string): Promise<boolean>;
  /** Users holding a credential password, oldest id first; `emails` narrows to those addresses,
   *  matched case-insensitively. */
  findPasswordHolders(input: { emails: readonly string[] | null }): Promise<PasswordHolderRow[]>;
  /** Marks these passwords as requiring a reset; a mark already set keeps its time. Answers how
   *  many were newly marked. */
  markPasswordResetRequired(input: { ids: readonly string[]; at: Instant }): Promise<number>;
  setFirstPassword(input: SetFirstUserPasswordRow): Promise<SetFirstUserPasswordResult>;
  /**
   * Confirms an unfinished account and drops every account row and passkey it holds, as ONE
   * serializable transaction; refuses, changing nothing, once it is confirmed or signed into.
   */
  adoptUnconfirmed(input: { id: string }): Promise<AdoptUnconfirmedAccountOutcome>;
  /** Confirms the address only while the row holds `email`, case aside; touches no other row. */
  markEmailConfirmed(input: { id: string; email: string }): Promise<EmailConfirmationOutcome>;
  /** Drops every link, passkey and two-step enrolment but the credential, only while
   *  unconfirmed; confirms nothing. */
  adoptByPasswordReset(input: { id: string; email: string }): Promise<ProofAdoption>;
  /** Drops every account but `vouchedBy`, every passkey and two-step enrolment, only while
   *  unconfirmed; confirms nothing. `link_gone` when the written vouching link is absent. */
  adoptByFederatedSignIn(input: {
    id: string;
    email: string;
    vouchedBy: FederatedProof;
    vouchingLinkWritten: boolean;
  }): Promise<ProofAdoption>;
  /** What `adoptByFederatedSignIn` would delete now (accounts, passkeys, two-step); reads only. */
  countFederatedAdoptionDrops(input: {
    id: string;
    email: string;
    vouchedBy: FederatedProof;
  }): Promise<number>;
  findPasskeyNudgeStatus(id: string): Promise<UserPasskeyNudgeStatus>;
  setPasskeyNudgeDismissedAt(input: { id: string; dismissedAt: Instant }): Promise<void>;
  findJoinOfferDismissedDomains(id: string): Promise<string[]>;
  addJoinOfferDismissedDomain(input: { id: string; domain: string }): Promise<void>;
  findDismissedTours(id: string): Promise<string[]>;
  addDismissedTour(input: { id: string; tour: string }): Promise<void>;
  updateProfile(input: StoredProfileChange): Promise<UserProfile>;
  findAccountInfo(id: string): Promise<UserAccountInfo | null>;
  findTraceExplorerTourPreference(id: string): Promise<UserTourPreference>;
  getLangyCodeAccessPreference(id: string): Promise<UserCodeAccessPreference>;
  setLangyCodeAccessPreference(id: string, preference: "github" | null): Promise<void>;
  setTraceExplorerTourDismissedAt(input: {
    id: string;
    dismissedAt: Instant;
  }): Promise<UserTourPreference>;
  /** The stored topic-to-choice map; a topic that is absent was never answered. */
  findNotificationPreferences(id: string): Promise<Record<string, UserNotificationChoice>>;
  setNotificationPreference(input: {
    id: string;
    topic: UserNotificationTopic;
    choice: UserNotificationChoice;
  }): Promise<void>;
  setLastLoginAt(input: { id: string; lastLoginAt: Instant }): Promise<void>;
  findLastHomePath(id: string): Promise<string | null>;
  setLastHomePath(input: { id: string; path: string | null }): Promise<void>;
  /** The database's clock: user's facts are stamped from it, never from one server's. */
  readClock(): Promise<Instant>;
  setDeactivatedAt(input: { id: string; deactivatedAt: Instant | null }): Promise<UserProfile>;
  /**
   * Holds the account for `suspensionId`, taking over a hold already set; keeps its moment. With
   * `from`, only takes over a hold that suspension `from` owns, in one write.
   */
  holdForSuspension(input: {
    id: string;
    suspensionId: string;
    heldAt: Instant;
    from?: string;
  }): Promise<void>;
  /** Clears the hold only while `suspensionId` owns it (ADR-209, decision 19). */
  releaseSuspensionHold(input: { id: string; suspensionId: string }): Promise<void>;
  isSuspensionHeld(id: string): Promise<boolean>;
  /**
   * Clears the deactivation in the same write that finds no hold, so a hold set meanwhile wins.
   * @throws {UserSuspendedError} when a suspension holds the account
   */
  reactivateUnlessHeld(input: { id: string }): Promise<UserProfile>;
  /** Deactivates `id` only while one of `others` stays active; two racing never both pass. */
  deactivateWhileOthersActive(input: {
    id: string;
    deactivatedAt: Instant;
    others: readonly string[];
  }): Promise<UserDeactivationOutcome>;
  setAvatar(input: { id: string; image: string | null }): Promise<void>;
  /** The usage report's count, install-wide: the part after the `@`, never an address. */
  countUsage(): Promise<UserUsageCount>;
  /** The same count, among these people only. */
  countUsageAmong(input: { userIds: readonly string[] }): Promise<UserUsageCount>;
  /** Which of these people last signed in at or after `since` (epoch ms). */
  findSignedInSince(input: { userIds: readonly string[]; since: number }): Promise<string[]>;
  /** Whether any account's address is on this domain, install-wide, case aside. */
  hasAccountOnDomain(domain: string): Promise<boolean>;
  /** Accounts created at or after `since` (epoch ms), newest first; `limit` already clamped. */
  findCreatedSince(input: { since: number; limit: number }): Promise<UserProfile[]>;
  /**
   * Active accounts by (updatedAt, id), strictly after `after`, changed at or before `upTo`
   * (epoch ms), `userIds` narrowing; `limit` already clamped. Install-wide on purpose.
   */
  findEmailVerifications(input: {
    after?: UserEmailVerificationPosition;
    upTo: number;
    limit: number;
    userIds?: readonly string[];
  }): Promise<UserEmailVerificationRow[]>;
  /**
   * Accounts whose address is on any of `domains` or a subdomain of one, oldest first,
   * case aside; the service passes both spellings of the domain.
   */
  findAccountsOnDomain(input: {
    domains: readonly string[];
    limit: number;
  }): Promise<UserAccountOnDomain[]>;
  /** Whether any account exists, install-wide. */
  hasAnyAccount(): Promise<boolean>;
  /**
   * The id of the earliest-created account, deactivated or not; null when there is none, or when
   * an erased account was created at or before it, since that one came first.
   */
  findFirstCreatedId(): Promise<string | null>;
  /** One page of every account, in id order after `afterId`, for user's lifecycle-fact step. */
  findBackfillPage(input: { afterId: string | null; limit: number }): Promise<UserBackfillRow[]>;
  /** One page of accounts whose stored address is not lower-case, in id order after `afterId`. */
  findMixedCaseAddressPage(input: {
    afterId: string | null;
    limit: number;
  }): Promise<UserAddressRow[]>;
  /** Writes `to` only while the row still holds `from`, so a save made meanwhile keeps it. */
  replaceAddress(input: { id: string; from: string; to: string }): Promise<UserAddressReplacement>;
}

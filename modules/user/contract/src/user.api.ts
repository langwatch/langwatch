import { moduleApi } from "@langwatch/module";

import type { MeProject, UserAvatarRestParams } from "./user-rest.schemas.ts";
import type {
  UserEmailVerification,
  UserEmailVerificationsInput,
  UserSignInAccount,
} from "./user-sign-in-account.ts";
import type { UserBudgetIncreaseRequested, UserHomePagePickerState } from "./user.responses.ts";
import type {
  UserCodeAccessPreference,
  UserApiRequestBudgetIncreaseInput,
} from "./user.schemas.ts";
import type {
  AdoptByFederatedSignInInput,
  AdoptUnconfirmedAccountOutcome,
  CreatePasskeyUserInput,
  CreateUserInput,
  CreatedUser,
  CredentialAccountInput,
  EmailConfirmationOutcome,
  InboxHolder,
  MarkEmailConfirmedInput,
  PasswordHolder,
  ProofAdoption,
  RemoveUserAvatarInput,
  RotateUserPasswordInput,
  SetOwnAvatarInput,
  UnlinkUserAccountInput,
  UnlinkUserAccountOutcome,
  UserCaller,
  UserEmailInput,
  UserLinkedAccount,
  UserPasswordRotationOutcome,
  SetFirstUserPasswordInput,
  SetFirstUserPasswordResult,
  SetUserAvatarInput,
  SetUserHomePathInput,
  UpdateUserEmailInput,
  UpdateUserProfileInput,
  UserAccountInfo,
  UserAccountOnDomain,
  UserAvatarResult,
  UserAvatarUrl,
  UserIdInput,
  UserLifecycleChangeInput,
  UserFullProfile,
  UserProfilesInput,
  UserSecureAccountOffer,
  UserProfile,
  UserSsoStatus,
  UserTourPreference,
  UserDismissedTours,
  UserDismissTourInput,
  UserNotificationPreference,
  UserNotificationPreferenceSaved,
  UserNotificationTopicInput,
  SetUserNotificationPreferenceInput,
} from "./user.ts";

/**
 * What the install-wide usage report counts here (ADR-156, section 10): the
 * people on the install by the domain of their address, counted in the
 * database so no address is ever read out.
 */
export interface UserUsageCount {
  readonly emailDomains: Readonly<Record<string, number>>;
}

/** Portable User use cases exposed to process peers and transports. */
export interface UserApi {
  findById(input: { id: string }): Promise<UserProfile | null>;
  /** Changes the name only; an address change is `updateEmail`, behind auth's door. */
  updateProfile(input: UpdateUserProfileInput): Promise<UserProfile>;
  /** Writes a normalized address and nothing else; auth's door ends the sessions after it. */
  updateEmail(input: UpdateUserEmailInput): Promise<UserProfile>;
  personalCallerFor(input: {
    project: { isPersonal: boolean; ownerUserId: string | null };
    callerUserId: string | undefined;
  }): string;
  getProfiles(input: UserProfilesInput): Promise<UserFullProfile[]>;
  getAccountInfo(input: UserIdInput): Promise<UserAccountInfo>;
  getSsoStatus(input: UserIdInput): Promise<UserSsoStatus>;
  updateLastLogin(input: UserIdInput): Promise<void>;
  /** Stamps the sign-in unless an operator is browsing as this account. */
  recordSignIn(input: { caller: UserCaller }): Promise<void>;
  getTraceExplorerTourPreference(input: UserIdInput): Promise<UserTourPreference>;
  dismissTraceExplorerTour(input: UserIdInput): Promise<UserTourPreference>;
  /** The page tours this person has closed, on any project or device. */
  getDismissedTours(input: UserIdInput): Promise<UserDismissedTours>;
  /** Records that this person closed a tour; closing it again changes nothing. */
  dismissTour(input: UserDismissTourInput): Promise<UserDismissedTours>;
  getLangyCodeAccessPreference(input: UserIdInput): Promise<UserCodeAccessPreference>;
  setLangyCodeAccessPreference(input: UserIdInput & UserCodeAccessPreference): Promise<void>;
  /** The person's own answer about one topic's browser notifications. */
  getNotificationPreference(input: UserNotificationTopicInput): Promise<UserNotificationPreference>;
  setNotificationPreference(
    input: SetUserNotificationPreferenceInput,
  ): Promise<UserNotificationPreferenceSaved>;
  /** Whether the account behind an id holds the platform-operator grant. */
  isOperator(input: { userId: string }): Promise<boolean>;
  /** Accounts whose id, name or address holds the query, for a platform operator's search. */
  searchForOperators(input: { query: string; limit: number }): Promise<UserProfile[]>;
  /** The account holding an address, matched on its stored lower-cased form, however typed. */
  findByEmail(input: UserEmailInput): Promise<UserProfile | null>;
  /**
   * The accounts stored under any spelling of one inbox (`inboxOf` in
   * organization-contract), oldest first.
   */
  findInboxHolders(input: Readonly<{ inbox: string }>): Promise<InboxHolder[]>;
  /**
   * The accounts behind one address, matched the way sign-in matches it, as ids, method codes,
   * flags and times only (ADR-202). Empty when there is none or the text is no address.
   */
  findSignInAccounts(input: Readonly<{ email: string }>): Promise<UserSignInAccount[]>;
  /**
   * A page of active accounts' address confirmation, by last change then id: strictly after
   * `after`, changed at or before `upTo` (epoch ms), `userIds` narrowing it. Ties page by id, so a
   * walk skips nobody. `limit` is clamped to 1..500.
   */
  listEmailVerifications(input: UserEmailVerificationsInput): Promise<UserEmailVerification[]>;
  /** Mints a directory account with no sign-in method of its own. */
  create(input: CreateUserInput): Promise<UserProfile>;
  /**
   * Commits the created fact for an account Better Auth wrote itself (social and single sign-on
   * sign-up), which never passes a mint here. Keyed by the user, so a repeat records nothing new.
   */
  recordCreated(input: UserIdInput): Promise<void>;
  /** Mints an account whose only sign-in method is the passkey about to be registered. */
  createPasskeyUser(input: CreatePasskeyUserInput): Promise<CreatedUser>;
  /**
   * An address proof adopts the unfinished account on it: one transaction confirms the address
   * and drops every sign-in method set before the proof; memberships stay (rulings 2026-10-06).
   */
  adoptUnconfirmedAccount(input: UserEmailInput): Promise<AdoptUnconfirmedAccountOutcome>;
  /**
   * Confirms the account's address in place, only while it still holds `email`, keeping every
   * sign-in method. Called by the owner of a flow that proved it (ADR-220 decisions 6 and 7).
   */
  markEmailConfirmed(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome>;
  /**
   * A completed password reset proves the address: an unconfirmed account drops every link,
   * passkey and two-step enrolment but the password the reset set, in one transaction, and stays
   * unconfirmed for the caller to confirm last. A confirmed account keeps them all (ADR-220, 6).
   */
  adoptByPasswordReset(input: MarkEmailConfirmedInput): Promise<ProofAdoption>;
  /**
   * A single sign-on that vouches for the address proves it: an unconfirmed account drops every
   * way in and two-step enrolment but `vouchedBy`, in one transaction, and stays unconfirmed for
   * the caller to confirm last. A confirmed account keeps them all (ADR-220 decision 6).
   */
  adoptByFederatedSignIn(input: AdoptByFederatedSignInInput): Promise<ProofAdoption>;
  /**
   * What that adoption would remove now, committing nothing: each way in but `vouchedBy`, each
   * passkey and two-step enrolment. Zero once confirmed or holding another address.
   */
  countFederatedAdoptionDrops(input: AdoptByFederatedSignInInput): Promise<number>;
  /** Mints the account auth's register door cleared, its address proof already spent (D-A1U-2). */
  registerCredentialAccount(input: CredentialAccountInput): Promise<CreatedUser>;
  hasPassword(input: UserIdInput): Promise<boolean>;
  setFirstPassword(input: SetFirstUserPasswordInput): Promise<SetFirstUserPasswordResult>;
  /** Holders of a credential password, oldest id first; `emails` narrows to those addresses,
   *  matched in any case. Read by auth's require-password-reset task. */
  findPasswordHolders(input: { emails: readonly string[] | null }): Promise<PasswordHolder[]>;
  /** Marks these users' passwords as requiring a reset now; a mark already set keeps its time. */
  markPasswordResetRequired(input: { userIds: readonly string[] }): Promise<{ marked: number }>;
  /** Whether to offer this person a passkey or two-step verification now, on this session. */
  getPasskeyOffer(
    input: UserIdInput & { sessionId: string | null },
  ): Promise<UserSecureAccountOffer>;
  dismissPasskeyNudge(input: UserIdInput): Promise<void>;
  /** The company domains this person said "no thanks" to being offered (D12). */
  findJoinOfferDismissedDomains(input: UserIdInput): Promise<string[]>;
  /** Remembers a "no thanks" for one domain; saying it twice changes nothing. */
  dismissJoinOffer(input: UserIdInput & { domain: string }): Promise<void>;
  /** Verifies the current password and replaces it, as ONE operation. */
  rotatePassword(input: RotateUserPasswordInput): Promise<UserPasswordRotationOutcome>;
  /** The Auth0 database identity, or absent where the person holds only social ones. */
  findAuth0DatabaseAccount(input: {
    userId: string;
  }): Promise<{ providerAccountId: string } | null>;
  listLinkedAccounts(input: { userId: string }): Promise<UserLinkedAccount[]>;
  /** Mounted sign-in providers a release flag holds back, so Settings offers none of them. */
  findHeldBackSignInMethods(): Promise<string[]>;
  unlinkAccount(input: UnlinkUserAccountInput): Promise<UnlinkUserAccountOutcome>;
  /** Removes one of the caller's own sign-in methods, refusing the last one. */
  unlinkOwnAccount(input: UnlinkUserAccountInput): Promise<void>;
  /** Retires an account, never the last active operator, in one write; records no fact. */
  deactivate(input: UserLifecycleChangeInput): Promise<UserProfile>;
  /** Records a written retirement as user's fact, at the instant the database stamped. */
  recordDeactivated(input: UserLifecycleChangeInput): Promise<void>;
  /** Refuses `user_suspended` while a suspension holds the account (ADR-209). */
  reactivate(input: UserLifecycleChangeInput): Promise<UserProfile>;
  /**
   * Sets or releases a suspension's hold on the account, so no other path reactivates it. The
   * hold belongs to the suspension that set it last; a release by another clears nothing. With
   * `from`, the hold changes hands only while suspension `from` still holds it.
   */
  setSuspensionHold(input: {
    id: string;
    held: boolean;
    suspensionId: string;
    from?: string;
  }): Promise<void>;
  /** Restores a retired account. Operators only. */
  reactivateAccount(input: { userId: string; caller: UserCaller }): Promise<void>;
  setAvatar(input: SetUserAvatarInput): Promise<UserAvatarResult>;
  /** Throttles, then stores the caller's own uploaded photo. */
  setOwnAvatar(input: SetOwnAvatarInput): Promise<UserAvatarResult>;
  removeAvatar(input: RemoveUserAvatarInput): Promise<void>;
  /** A signed URL for an uploaded avatar; anything that is not one is refused as not found. */
  getAvatarUrl(input: UserAvatarRestParams): Promise<UserAvatarUrl>;
  findLastHomePath(input: UserIdInput): Promise<string | null>;
  setLastHomePath(input: SetUserHomePathInput): Promise<void>;

  // -- the /me dashboard -----------------------------------------------------

  requestBudgetIncrease(
    input: UserApiRequestBudgetIncreaseInput & { userId: string },
  ): Promise<UserBudgetIncreaseRequested>;
  getHomePagePickerState(input: {
    userId: string;
    organizationId: string;
  }): Promise<UserHomePagePickerState>;

  // -- the /api/me/project door ---------------------------------------------

  /** The identity of the project a calling key belongs to, for `/api/me/project`. */
  getKeyProject(input: { projectId: string }): Promise<MeProject>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(): Promise<UserUsageCount>;
  /** The same figures for one organization, counted over the members the caller names. */
  countUsageForMembers(input: { memberUserIds: readonly string[] }): Promise<UserUsageCount>;
  /** Which of these people last signed in at or after `since` (epoch ms). */
  findSignedInSince(input: {
    userIds: readonly string[];
    since: number;
  }): Promise<readonly string[]>;
  /** Whether anybody with an address on this domain has an account; no address leaves. */
  hasAccountOnDomain(input: { domain: string }): Promise<boolean>;
  /**
   * Accounts created at or after `since` (epoch ms), newest first, install-wide for an
   * operator's read.
   * `limit` is clamped to 1..500.
   */
  findCreatedSince(input: { since: number; limit: number }): Promise<UserProfile[]>;
  /**
   * Accounts whose address is on `domain` or a subdomain of it, oldest first, install-wide; only
   * ids and creation times leave. Callers pass the lower-case ASCII form; the Unicode form
   * matches too. `limit` is clamped to 1..500.
   */
  findAccountsOnDomain(input: { domain: string; limit: number }): Promise<UserAccountOnDomain[]>;
  /** Whether the installation holds any account at all; false only on a fresh install. */
  hasAnyAccount(): Promise<boolean>;
  /**
   * Whether this account is the install's first-created one, deactivated or not. Once the first
   * account was erased no remaining one is.
   */
  isFirstCreatedAccount(input: { userId: string }): Promise<boolean>;
}

export const UserApi = moduleApi<UserApi>()("user");

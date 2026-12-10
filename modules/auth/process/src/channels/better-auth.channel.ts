import type {
  AdoptionRetirement,
  RetireWaysInAfterAdoptionInput,
  VerifyProvedAddressInput,
  SignInMethodPolicy,
} from "@langwatch/identity-contract";
import type { OrganizationUserRole } from "@langwatch/organization-contract";

/**
 * The ONE Better Auth instance and its collaborators. Instance is a port (not
 * imported) because configuration mismatch returns silent null, not loud failure.
 */

/**
 * ADR-027 SSO gate and ADR-117 method policy. federationCapable is synchronous
 * by contract; other two may read (licensing store).
 */
export abstract class BetterAuthFederation {
  /**
   * Whether this deployment registers any federated method at all.
   * Synchronous; answering `false` leaves every route untouched, which is
   * the zero-behaviour-change path an email-mode deployment takes.
   */
  abstract federationCapable(): boolean;

  /** The resolved sign-in method policy the enforcement backstop reads. */
  abstract resolveSignInMethodPolicy(): Promise<SignInMethodPolicy>;

  /**
   * The platform SSO licence gate: whether federation is allowed AT ALL on
   * this deployment. Domain auto-join and every `ssoDomain` enforcement ride
   * it (ADR-027 site #4).
   */
  abstract platformSsoAllowed(): Promise<boolean>;
}

/**
 * Identity ceremonies for storage adapter and database hooks (ADR-101 §2,
 * ADR-116 §5). A user delete is erasure; account attach/detach is identifier.
 */
export abstract class BetterAuthIdentityCeremonies {
  abstract beforeUserDelete(user: { id: string }): Promise<void>;

  /**
   * Attaches the account's identifier and answers the row id Better Auth must
   * write, or `pinned: false` when no ceremony ran (identity convention).
   */
  abstract createAccountIdentifier(account: BetterAuthAccountRow): Promise<BetterAuthAccountPin>;

  abstract beforeAccountDelete(account: BetterAuthAccountRow): Promise<void>;

  /** After a proof's adoption (ADR-220, 6): identity retires the ways in it removed but `keep`. */
  abstract retireWaysInAfterAdoption(
    input: RetireWaysInAfterAdoptionInput,
  ): Promise<AdoptionRetirement>;

  /** The adoption's last identity step, once nothing removed is left live: verify the address. */
  abstract verifyProvedAddressAfterAdoption(input: VerifyProvedAddressInput): Promise<void>;
}

/** The `Account` fields a ceremony reads. Structural on purpose. */
export type BetterAuthAccountRow = Readonly<{
  id?: unknown;
  userId?: unknown;
  providerId?: unknown;
  issuer?: unknown;
  accountId?: unknown;
  createdAt?: unknown;
}>;

/** Whether the account-create ceremony pinned the row id Better Auth must write. */
export type BetterAuthAccountPin = { pinned: true; data: { id: string } } | { pinned: false };

/**
 * Announcements from sign-up and session, fire-and-forget only. Throwing here
 * would fail the ceremony.
 */
export abstract class BetterAuthAnnouncements {
  /** Nurturing, when a new person signs up; it derives PostHog signed_up. Ids only. */
  abstract signUpNurturing(input: { userId: string }): void;

  /** An error that was caught and swallowed, reported where operators look. */
  abstract reportError(error: unknown): void;

  /** The signup notification the team watches. */
  abstract announceSignup(input: {
    userId: string;
    userName: string;
    userEmail: string;
    organizationId: string;
    organizationName: string;
  }): void;

  /** Nurturing, when a new user joins an organization through its domain. Ids only. */
  abstract ssoAutoAddNurturing(input: {
    userId: string;
    organizationId: string;
    organizationName: string;
    role: OrganizationUserRole;
  }): void;

  /** Nurturing, once per session a member of some organization mints. Ids only. */
  abstract sessionNurturing(input: { userId: string }): void;
}

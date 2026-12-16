import type {
  BackfillIdentifierRow,
  BreakGlassBinding,
  IdentifierFact,
  JoinCandidateOrganization,
  JoinRequestAggregateState,
  MfaEnrollmentState,
  SsoConnectionState,
  SsoCredentialKind,
} from "@langwatch/identity-contract";
import type { Instant } from "@langwatch/time";

import type { IdentityEvent } from "../../eventing/identity-state.projection.ts";
import type { SsoConnectionHistoryEntry } from "../../features/sso-connection/repositories/sso-connection-history.repository.ts";
import type { SsoConnectionRegistrationSlot } from "../../features/sso-connection/repositories/sso-connection-registration.repository.ts";
import type { SsoEngineProviderRow } from "../../features/sso-connection/rules/sso-engine-provider.rules.ts";
import type { BackfillAccountRow } from "../identity-backfill.repository.ts";
import type { IdentifierReservationHolder } from "../identity-reservations.repository.ts";
import type { LegacySignInAccount } from "../identity-signin-accounts.repository.ts";
import type { IdentityVerificationRecord } from "../identity-verification.repository.ts";

/** The `User` row as the memory tier keeps it, plus the opaque payload a
 *  newborn commit carries through. */
interface MemoryUserRow {
  id: string;
  email: string | null;
  emailVerified: boolean;
  createdAtMs: number;
  userHashKey: string | null;
  /** `User.lastLoginAt`; absent reads as never signed into. */
  lastLoginAtMs?: number | null;
  /** `User.passkeySignupClaimHash` is set; absent reads as none. */
  passkeySignupPending?: boolean;
  payload: Record<string, unknown>;
}

/**
 * One in-memory store behind every identity repository twin, the way one
 * Postgres connection sits behind every Prisma one: the heads rows are what
 * reservations, verification, and backfill answer from.
 */
export class MemoryIdentityStore {
  static create(): MemoryIdentityStore {
    return new MemoryIdentityStore();
  }

  private constructor() {}

  readonly users = new Map<string, MemoryUserRow>();
  readonly identifiers = new Map<string, IdentifierFact>();
  readonly accounts = new Map<string, BackfillAccountRow[]>();
  /** Legacy `Passkey` rows, counted per user. */
  readonly passkeyCounts = new Map<string, number>();
  readonly backfillIdentifiers = new Map<string, BackfillIdentifierRow[]>();
  readonly reservations = new Map<string, IdentifierReservationHolder>();
  readonly verifications = new Map<string, IdentityVerificationRecord>();
  readonly mfaEnrollments = new Map<string, MfaEnrollmentState>();
  readonly mfaRequiringSlugs = new Map<string, readonly string[]>();
  readonly joinRequests = new Map<string, JoinRequestAggregateState>();
  readonly joinRejections = new Map<string, Instant>();
  readonly joinCandidates = new Map<string, JoinCandidateOrganization[]>();
  readonly ssoConnections = new Map<string, SsoConnectionState>();
  /** Registration slots, keyed `organizationId:kind`. */
  readonly ssoRegistrationSlots = new Map<string, SsoConnectionRegistrationSlot>();
  /** The engine's provider rows, keyed by the connection they project. */
  readonly ssoEngineProviders = new Map<string, SsoEngineProviderRow>();
  /** When the re-proof sweep last LOOKED at a connection, by its id. */
  readonly ssoReproofCursors = new Map<string, number>();
  /** The credential vault's twin, keyed by the reference a write minted. */
  readonly ssoCredentials = new Map<
    string,
    { organizationId: string; connectionId: string; kind: SsoCredentialKind; value: string }
  >();
  /** Every sign-in a connection decided, as the activity table records it. */
  readonly ssoAuthentications: {
    organizationId: string;
    connectionId: string;
    userId: string;
    authenticatedAtMs: number;
    providerAccountId: string | null;
  }[] = [];
  /** Each connection's history panel, keyed `organizationId:connectionId`, newest first. */
  readonly ssoConnectionHistory = new Map<string, SsoConnectionHistoryEntry[]>();
  /** The identity log: every person's events, in the order they landed. */
  readonly identityEvents: IdentityEvent[] = [];
  readonly organizationNames = new Map<string, string>();
  /** Each organization's member user ids, the legacy stranding check's membership read. */
  readonly organizationMembers = new Map<string, string[]>();
  readonly organizationAdmins = new Map<string, { userId: string; email: string }[]>();
  readonly finalizedUsers = new Set<string>();
  /** Ids of the `Account` and `AccountCredential` rows still holding a provider token. */
  readonly oauthTokenHolders = {
    accountRows: new Set<string>(),
    credentialRows: new Set<string>(),
  };
  /** Users an operator rolled back: nothing turns their sign-in switch on again. */
  readonly pinnedUsers = new Set<string>();
  /** Users carrying `User.deactivatedAt`, which the memory user row does not hold. */
  readonly deactivatedUsers = new Set<string>();
  /** Keyed by the lowercased address, the way the legacy read matches it. */
  readonly legacySignInAccounts = new Map<string, LegacySignInAccount>();
  readonly breakGlassBindings = new Map<string, BreakGlassBinding>();
  /** Activation reservations, keyed by the command that took them. */
  readonly breakGlassReservations = new Map<
    string,
    { commandId: string; organizationId: string; connectionId: string }
  >();

  findUserRow(args: { userId: string }): MemoryUserRow | null {
    return this.users.get(args.userId) ?? null;
  }

  findIdentifiersForUser(args: { userId: string }): IdentifierFact[] {
    return [...this.identifiers.values()].filter((fact) => fact.userId === args.userId);
  }

  findIdentityEvents(args: { userId: string }): IdentityEvent[] {
    return this.identityEvents.filter((event) => event.aggregateId === args.userId);
  }

  static rejectionKey(args: { userId: string; organizationId: string }): string {
    return `${args.userId}:${args.organizationId}`;
  }
}

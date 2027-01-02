import type {
  InviteStatus,
  OrganizationJoinSetting,
  Organization,
  OrganizationJsonValue,
  OrganizationCurrency,
  OrganizationIntent,
  OrganizationKind,
  OrganizationUserRole,
  PersonalFeatures,
  PricingModel,
  TeamUserRole,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { SeatHold } from "../seat-hold.repository.ts";

/** One organization row, the fields the organization repository owns. */
export interface MemoryOrganizationRow {
  /** Absent reads as a customer's organization. */
  kind?: OrganizationKind;
  /** The email domain the organization claims for SSO auto-join (ADR-116). */
  ssoDomain?: string | null;
  ssoProvider?: string | null;
  /** The licence a mint or an upload wrote; absent reads as unlicensed. */
  license?: string | null;
  /** Licensing's Connect facts, as organization keeps them (ORG-CONNECT-WRITES). */
  connectServicesDisabled?: string[];
  connectLastSyncAt?: Instant | null;
  connectLastSyncError?: string | null;
  licenseExpiresAt?: Instant | null;
  licenseLastValidatedAt?: Instant | null;
  id: string;
  name: string;
  slug: string;
  supportContact: string | null;
  presenceEnabled: boolean;
  traceSharingEnabled: boolean;
  primaryIntent: OrganizationIntent | null;
  s3Endpoint: string | null;
  s3AccessKeyId: string | null;
  s3SecretAccessKey: string | null;
  s3Bucket: string | null;
  stripeCustomerId: string | null;
  /** Absent reads as the twin's own projection: SEAT_EVENT in USD. */
  pricingModel?: PricingModel;
  currency?: OrganizationCurrency;
  sentPlanLimitAlert?: Instant | null;
  /** Every sign-up answer the organization carries, guided onboarding among
   *  them. Shapeless here for the reason it is shapeless in Postgres. */
  signupData?: Record<string, unknown> | null;
  /** How colleagues on a matching domain get in; absent reads as asking. */
  domainJoin?: OrganizationJoinSetting["domainJoin"];
  joinDomains?: string[];
  /** The seat a joiner without an invitation lands on (ADR-171); absent reads as MEMBER. */
  joinerRole?: "MEMBER" | "DEVELOPER";
  /** The seat a SCIM create or first single sign-on lands on; absent reads as FULL. */
  directorySeat?: "FULL" | "LITE";
  /** The CLI/device session ceiling in days; absent reads as unbounded. */
  maxSessionDurationDays?: number;
  /** Whether the docs playground may connect (ADR-185); absent reads as on. */
  docsPlaygroundSessionsEnabled?: boolean;
  /** When the docs playground was last turned off; absent reads as never. */
  docsPlaygroundSessionsDisabledAt?: Instant;
  /** The sign-in security columns (GAC-09, GAC-10); absent reads as no rule. */
  lockoutAfterFailedAttempts?: number;
  lockoutMinutes?: number;
  sessionIdleTimeoutMinutes?: number;
  sessionMaxLifetimeMinutes?: number;
  /** The per-file dataset limit an operator set, in mebibytes. */
  datasetAttachmentMaxMb?: number | null;
  /** The organization's own Instant Evals consent; absent reads as not given. */
  instantEvalsEnabledAt?: Instant | null;
  instantEvalsEnabledByUserId?: string | null;
  /** An admin's acceptance of the PII Redaction Model's price; absent reads as not given. */
  piiRedactionModelAcceptedAt?: Instant | null;
  piiRedactionModelAcceptedByUserId?: string | null;
  piiChecksPriceAcceptedAt?: Instant | null;
  piiChecksPriceAcceptedByUserId?: string | null;
  /** The private route labels the organization was first seen with; absent reads as none. */
  privateClickHouseLabel?: string | null;
  privateS3Label?: string | null;
  /** Who created the organization; absent reads as not recorded. */
  foundedByUserId?: string | null;
  createdAt: Instant;
  updatedAt: Instant;
}

/** One team row, personal or shared. */
export interface MemoryTeamRow {
  id: string;
  name: string;
  slug: string;
  organizationId: string;
  isPersonal: boolean;
  ownerUserId: string | null;
  archivedAt: Instant | null;
  createdAt: Instant;
  updatedAt: Instant;
  departmentId?: string | null;
}

/** One organization-level membership row. */
export interface MemoryOrganizationUserRow {
  userId: string;
  organizationId: string;
  role: OrganizationUserRole;
  disabledAt: Instant | null;
  createdAt: Instant;
  updatedAt: Instant;
  /** The grant intent an unfinished automatic admission is resumed from. */
  pendingSsoGrantId?: string | null;
  departmentId?: string | null;
  /** When the current full seat was taken; absent or null reads as `createdAt`. */
  fullSeatSince?: Instant | null;
  /** Set when admission left the person waiting for a seat. */
  seatPendingSince?: Instant | null;
  /** The person waits for a Lite Member seat only, never a full one. */
  seatPendingLite?: boolean;
  /** A Billing-only member (ADR-205). */
  billingOnly?: boolean;
  /** Moved by one on every role write; absent reads as 0. */
  roleVersion?: number;
  /** The paid role change the newest role write applied; null or absent for a direct write. */
  lastRoleChangeId?: string | null;
}

/** One person, the fields the membership repository joins against. */
export interface MemoryUserRow {
  id: string;
  name: string | null;
  email: string | null;
  deactivatedAt: Instant | null;
  /** The legacy verified-email flag; absent reads as unverified. */
  emailVerified?: boolean;
}

/** One invitation row, every column the invite repository reads or writes. */
export interface MemoryOrganizationInviteRow {
  id: string;
  email: string;
  inviteCode: string;
  expiration: Instant | null;
  status: InviteStatus;
  organizationId: string;
  teamIds: string;
  teamAssignments: OrganizationJsonValue | null;
  role: OrganizationUserRole;
  requestedBy: string | null;
  subscriptionId: string | null;
  acceptedByUserId: string | null;
  acceptedViaIdentifierId: string | null;
  /** The Billing grant and no seat (ADR-205). */
  billingOnly?: boolean;
  createdAt: Instant;
  updatedAt: Instant;
}

/** One member removed or disabled, and when. */
export interface MemoryMemberDepartureRow {
  organizationId: string;
  userId: string;
  occurredAt: Instant;
  /** Whether the person held a full seat when they left, as the live fact records it. */
  heldFullSeat: boolean;
}

/** One team-scoped membership row (the `TeamUser` join table). */
interface MemoryTeamUserRow {
  teamId: string;
  userId: string;
  role: TeamUserRole;
  customRoleId: string | null;
  createdAt: Instant;
  updatedAt: Instant;
}

/** One custom role, the fields a seat's assignability check reads. */
interface MemoryCustomRoleRow {
  id: string;
  organizationId: string;
  name: string;
  kind: string;
  permissions: unknown;
}

/** One audit-trail entry, platform or gateway shaped (ADR consolidated). */
export interface MemoryAuditLogRow {
  id: string;
  createdAt: Instant;
  userId: string | null;
  organizationId: string | null;
  projectId: string | null;
  action: string;
  payload: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  error: string | null;
  args: unknown;
  targetKind: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  /** Who really acted, where that is not `userId`; absent reads as nobody else. */
  actorUserId?: string | null;
  metadata?: unknown;
}

/** One project row, only the columns the personal workspace needs. */
interface MemoryProjectRow {
  id: string;
  name: string;
  slug: string;
  apiKey: string;
  /** The stored LangWatchQL key; absent reads as none. */
  lwqlKey?: string;
  /** The project's kind; absent reads as an application project. */
  kind?: string;
  teamId: string;
  isPersonal: boolean;
  ownerUserId: string | null;
  organizationId: string | null;
  archivedAt: Instant | null;
  createdAt: Instant;
  updatedAt: Instant;
  personalFeatures: PersonalFeatures | null;
}

/** One group row, its membership held as a plain set of user ids. */
export interface MemoryGroupRow {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  externalId: string | null;
  scimSource: string | null;
  memberIds: Set<string>;
  createdAt: Instant;
  updatedAt: Instant;
}

/** The contract's organization over a memory row, every column the row lacks at its default. */
export function organizationOfRow(row: MemoryOrganizationRow): Organization {
  return {
    id: row.id,
    name: row.name,
    phoneNumber: null,
    slug: row.slug,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    usageSpendingMaxLimit: null,
    maxSessionDurationDays: 30,
    mfaRequired: false,
    signupData: (row.signupData ?? null) as Organization["signupData"],
    signedDPA: false,
    elasticsearchNodeUrl: null,
    elasticsearchApiKey: null,
    useCustomElasticsearch: false,
    s3Endpoint: row.s3Endpoint,
    s3AccessKeyId: row.s3AccessKeyId,
    s3SecretAccessKey: row.s3SecretAccessKey,
    s3Bucket: row.s3Bucket,
    useCustomS3: false,
    sentPlanLimitAlert: null,
    ssoDomain: null,
    ssoProvider: null,
    domainJoin: "invite_only",
    joinDomains: [],
    presenceEnabled: row.presenceEnabled,
    traceSharingEnabled: row.traceSharingEnabled,
    supportContact: row.supportContact,
    primaryIntent: row.primaryIntent,
    promoCode: null,
    stripeCustomerId: row.stripeCustomerId,
    currency: "USD",
    pricingModel: "SEAT_EVENT",
  };
}

/**
 * The rows the organization, team and group memory repositories share — one
 * instance per boot, the way `MemoryProjectDatabase` shares tables across the
 * project module's repositories.
 */
export class MemoryOrganizationDatabase {
  readonly organizations = new Map<string, MemoryOrganizationRow>();
  /** Organizations marked as a self-hosted licence customer. */
  readonly selfHostedCustomers = new Set<string>();
  /** Licensing's licence keys by organization, the twin of its share (C3-KEY-HASH). */
  readonly licensingLicenseKeys = new Map<string, string>();
  readonly teams = new Map<string, MemoryTeamRow>();
  readonly organizationUsers: MemoryOrganizationUserRow[] = [];
  /** Members removed or disabled, the twin of the member facts the lifecycle stream records. */
  readonly memberDepartures: MemoryMemberDepartureRow[] = [];
  readonly projects = new Map<string, MemoryProjectRow>();
  readonly groups = new Map<string, MemoryGroupRow>();
  readonly users = new Map<string, MemoryUserRow>();
  readonly teamUsers: MemoryTeamUserRow[] = [];
  readonly customRoles = new Map<string, MemoryCustomRoleRow>();
  readonly auditLogs: MemoryAuditLogRow[] = [];
  readonly invites = new Map<string, MemoryOrganizationInviteRow>();
  /** Full seats still counted after a removal, one per organization and person. */
  readonly seatHolds: SeatHold[] = [];

  static create(): MemoryOrganizationDatabase {
    return new MemoryOrganizationDatabase();
  }

  private constructor() {}
}

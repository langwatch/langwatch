/**
 * Staff access (ADR-202): an operator's coding agent asks for one hour of access, the operator
 * approves each request with a passkey, the agent redeems once. These are the shapes the
 * operator's pages read. Spec: modules/staff-access/specs/staff-access-approval.feature
 */
import { accountSuspensionPreviewListSchema } from "@langwatch/account-suspension-contract";
import {
  passkeyAssertionOptionsSchema,
  passkeyAssertionResponseSchema,
} from "@langwatch/auth-contract";
import { STAFF_ACCESS_SCOPES } from "@langwatch/authz-contract";
import type { Named } from "@langwatch/module";
import { plusAddressChangeSchema } from "@langwatch/organization-contract";
import { z } from "zod";

/** The system flag that, with cloud ops, opens every staff access surface. */
export const STAFF_ACCESS_FLAG = "ops_agent_access_enabled" as const;

/** Requester keys start with this; ops tokens with {@link STAFF_ACCESS_OPS_TOKEN_PREFIX}. */
export const STAFF_ACCESS_REQUESTER_KEY_PREFIX = "lwsr_" as const;
export const STAFF_ACCESS_OPS_TOKEN_PREFIX = "lwsa_" as const;

/** What the operator types to revoke every live session at once. */
export const STAFF_ACCESS_REVOKE_ALL_CONFIRMATION = "revoke all" as const;

/** The audit-log principal a staff session acts as, whatever its scopes. */
export const STAFF_ACCESS_PRINCIPAL = "LangWatch Support" as const;

/** The operator's preference topic for the push an agent's request sends them. */
export const STAFF_ACCESS_NOTIFICATION_TOPIC = "staff-access" as const;

/** The approval page of one request, on this installation's origin. */
export function staffAccessApprovalPath({ requestId }: { requestId: string }): string {
  return `/ops/agents/approve/${encodeURIComponent(requestId)}`;
}

export const STAFF_ACCESS_REASON_MAX_LENGTH = 500;

/** What an `ops:lease` may do and for how long (ADR-219); the rationale is decision 11 there. */
export const STAFF_ACCESS_LEASE_LIMITS = {
  minMinutes: 60,
  maxMinutes: 480,
  defaultMinutes: 60,
  targetsPerCall: 10,
  accountsPerHour: 30,
  domainsPerHour: 12,
  accountAgeHours: 48,
  /** A domain more accounts use than this is established, whatever their age. */
  domainAccountsMax: 25,
} as const;
export const STAFF_ACCESS_MACHINE_MAX_LENGTH = 200;

/** What one `platform:feature-flag-rule` approval may write (ADR-222). */
export const STAFF_ACCESS_FEATURE_FLAG_RULE_LIMITS = {
  /** Organizations one request names; one rule each. */
  organizationsPerRequest: 50,
  /** The feature-flag module's own cap on one flag's rules, which the merged list must fit. */
  rulesPerFlag: 50,
} as const;

/** A lease's length in the operator's words: "1 hour", "4 hours", "1 hour 30 minutes". */
export function leaseLengthText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourText = hours === 1 ? "1 hour" : `${hours} hours`;
  return rest === 0 ? hourText : `${hourText} ${rest} minutes`;
}
export const STAFF_ACCESS_REQUESTER_NAME_MAX_LENGTH = 80;

export const staffAccessScopeSchema = z.enum(STAFF_ACCESS_SCOPES);
export type StaffAccessScopeName = z.infer<typeof staffAccessScopeSchema>;

export const staffAccessRequestStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "redeemed",
  "expired",
  "revoked",
]);
export type StaffAccessRequestStatus = z.infer<typeof staffAccessRequestStatusSchema>;

/** One enrolled agent of the signed-in operator; the key itself is shown only at enrolment. */
const staffAccessRequesterViewSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export interface StaffAccessRequesterViewSchema extends Named<
  typeof staffAccessRequesterViewSchemaDefinition
> {}
export const staffAccessRequesterViewSchema: StaffAccessRequesterViewSchema =
  staffAccessRequesterViewSchemaDefinition;
export type StaffAccessRequesterView = z.infer<typeof staffAccessRequesterViewSchema>;

/** One request or session, as the operator console and the approval page show it. */
const staffAccessSessionViewSchemaDefinition = z.object({
  requestId: z.string(),
  status: staffAccessRequestStatusSchema,
  scopes: z.array(staffAccessScopeSchema),
  organizationId: z.string().nullable(),
  organizationName: z.string().nullable(),
  /** The ops functions the approval names, with what each reads. */
  functions: z.array(z.object({ name: z.string(), title: z.string(), scope: z.string() })),
  /** A copy side's other organization: the target of a source, the source of a target. */
  counterpartOrganizationId: z.string().nullable(),
  counterpartOrganizationName: z.string().nullable(),
  /** The people an `account:suspend` request names (ADR-209), each with their email. */
  subjects: z.array(z.object({ userId: z.string(), email: z.string().nullable() })),
  /** The sign-up email domains a `signup:ban-domain` request names (ADR-218). */
  bannedDomains: z.array(z.string()),
  /** The domains a `signup:allow-plus-domain` request names (ADR-221). */
  plusAddressDomains: z.array(z.string()),
  /** Which way that request changes them; null for every other request. */
  plusAddressChange: plusAddressChangeSchema.nullable(),
  /** How long an `ops:lease` lasts from its redeem (ADR-219); null for every other request. */
  leaseMinutes: z.number().int().nullable(),
  /**
   * The flag, value and organizations a `platform:feature-flag-rule` request writes (ADR-222);
   * null for every other request. A name is null when the organization no longer exists.
   */
  featureFlagRule: z
    .object({
      flagKey: z.string(),
      enabled: z.boolean(),
      organizations: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
    })
    .nullable(),
  reason: z.string(),
  machine: z.string(),
  requestIp: z.string().nullable(),
  requesterName: z.string(),
  ownerUserId: z.string(),
  ownerEmail: z.string().nullable(),
  /** The operator reading this enrolled the agent, so only they can open its approval page. */
  isOwnedByViewer: z.boolean(),
  spendApproved: z.boolean(),
  createdAt: z.string(),
  /** When an undecided request lapses. */
  expiresAt: z.string(),
  approvedAt: z.string().nullable(),
  redeemedAt: z.string().nullable(),
  /** When a redeemed session's key stops working. */
  accessExpiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export interface StaffAccessSessionViewSchema extends Named<
  typeof staffAccessSessionViewSchemaDefinition
> {}
export const staffAccessSessionViewSchema: StaffAccessSessionViewSchema =
  staffAccessSessionViewSchemaDefinition;
export type StaffAccessSessionView = z.infer<typeof staffAccessSessionViewSchema>;

/** The approval page: the request plus what the ceremony will ask of the operator. */
const staffAccessApprovalViewSchemaDefinition = z.object({
  ...staffAccessSessionViewSchemaDefinition.shape,
  /** Whether approving needs the organization name typed, with and without the spend tick. */
  typedNameRequired: z.object({ withSpend: z.boolean(), withoutSpend: z.boolean() }),
  /** Spend can be ticked only for a support request. */
  spendOffered: z.boolean(),
  /** What a copy target lets the server create there; the passkey signs it. Empty otherwise. */
  copyGrant: z.array(z.string()),
  /** Whether approving needs every account's email typed: a suspend request only. */
  typedAccountEmailRequired: z.boolean(),
  /** What suspending each named person would change; null for every other request. */
  suspendPreviews: accountSuspensionPreviewListSchema.nullable(),
});
export interface StaffAccessApprovalViewSchema extends Named<
  typeof staffAccessApprovalViewSchemaDefinition
> {}
export const staffAccessApprovalViewSchema: StaffAccessApprovalViewSchema =
  staffAccessApprovalViewSchemaDefinition;
export type StaffAccessApprovalView = z.infer<typeof staffAccessApprovalViewSchema>;

const staffAccessOverviewSchemaDefinition = z.object({
  hasPasskey: z.boolean(),
  requesters: z.array(staffAccessRequesterViewSchema),
  /** Live and recent sessions across every operator, newest first. */
  sessions: z.array(staffAccessSessionViewSchema),
  /** The signed-in operator's own requests still waiting for their passkey. */
  awaitingYou: z.array(staffAccessSessionViewSchema),
});
export interface StaffAccessOverviewSchema extends Named<
  typeof staffAccessOverviewSchemaDefinition
> {}
export const staffAccessOverviewSchema: StaffAccessOverviewSchema =
  staffAccessOverviewSchemaDefinition;
export type StaffAccessOverview = z.infer<typeof staffAccessOverviewSchema>;

export const staffAccessAssertionOptionsSchema = passkeyAssertionOptionsSchema;

const staffAccessEnrolInputSchemaDefinition = z.object({
  name: z.string().trim().min(1).max(STAFF_ACCESS_REQUESTER_NAME_MAX_LENGTH),
  assertion: passkeyAssertionResponseSchema,
});
export interface StaffAccessEnrolInputSchema extends Named<
  typeof staffAccessEnrolInputSchemaDefinition
> {}
export const staffAccessEnrolInputSchema: StaffAccessEnrolInputSchema =
  staffAccessEnrolInputSchemaDefinition;
export type StaffAccessEnrolInput = z.infer<typeof staffAccessEnrolInputSchema>;

/** The enrolment's answer: the requester key, shown this once and never again. */
const staffAccessEnrolledSchemaDefinition = z.object({
  requesterKey: z.string(),
  requester: staffAccessRequesterViewSchema,
});
export interface StaffAccessEnrolledSchema extends Named<
  typeof staffAccessEnrolledSchemaDefinition
> {}
export const staffAccessEnrolledSchema: StaffAccessEnrolledSchema =
  staffAccessEnrolledSchemaDefinition;
export type StaffAccessEnrolled = z.infer<typeof staffAccessEnrolledSchema>;

const staffAccessRequesterIdInputSchemaDefinition = z.object({ requesterId: z.string().min(1) });
export interface StaffAccessRequesterIdInputSchema extends Named<
  typeof staffAccessRequesterIdInputSchemaDefinition
> {}
export const staffAccessRequesterIdInputSchema: StaffAccessRequesterIdInputSchema =
  staffAccessRequesterIdInputSchemaDefinition;
const staffAccessRequestIdInputSchemaDefinition = z.object({ requestId: z.string().min(1) });
export interface StaffAccessRequestIdInputSchema extends Named<
  typeof staffAccessRequestIdInputSchemaDefinition
> {}
export const staffAccessRequestIdInputSchema: StaffAccessRequestIdInputSchema =
  staffAccessRequestIdInputSchemaDefinition;

/** What the operator decided on the page: the spend tick and the typed organization name. */
const staffAccessApprovalChoiceSchemaDefinition = z.object({
  requestId: z.string().min(1),
  spendApproved: z.boolean(),
  typedOrganizationName: z.string().max(500).optional(),
  /** The emails of the accounts a suspend request names, typed by the operator, one per line. */
  typedAccountEmail: z.string().max(13_000).optional(),
});
export interface StaffAccessApprovalChoiceSchema extends Named<
  typeof staffAccessApprovalChoiceSchemaDefinition
> {}
export const staffAccessApprovalChoiceSchema: StaffAccessApprovalChoiceSchema =
  staffAccessApprovalChoiceSchemaDefinition;
export type StaffAccessApprovalChoice = z.infer<typeof staffAccessApprovalChoiceSchema>;

const staffAccessApproveInputSchemaDefinition = z.object({
  ...staffAccessApprovalChoiceSchemaDefinition.shape,
  assertion: passkeyAssertionResponseSchema,
});
export interface StaffAccessApproveInputSchema extends Named<
  typeof staffAccessApproveInputSchemaDefinition
> {}
export const staffAccessApproveInputSchema: StaffAccessApproveInputSchema =
  staffAccessApproveInputSchemaDefinition;
export type StaffAccessApproveInput = z.infer<typeof staffAccessApproveInputSchema>;

const staffAccessRevokeAllInputSchemaDefinition = z.object({ confirmation: z.string() });
export interface StaffAccessRevokeAllInputSchema extends Named<
  typeof staffAccessRevokeAllInputSchemaDefinition
> {}
export const staffAccessRevokeAllInputSchema: StaffAccessRevokeAllInputSchema =
  staffAccessRevokeAllInputSchemaDefinition;
/** The kill switch's answer: how many ended, and how many failed and need another try. */
const staffAccessRevokedCountSchemaDefinition = z.object({
  revoked: z.number().int(),
  failed: z.number().int(),
});
export interface StaffAccessRevokedCountSchema extends Named<
  typeof staffAccessRevokedCountSchemaDefinition
> {}
export const staffAccessRevokedCountSchema: StaffAccessRevokedCountSchema =
  staffAccessRevokedCountSchemaDefinition;
const staffAccessOkSchemaDefinition = z.object({ ok: z.literal(true) });
export interface StaffAccessOkSchema extends Named<typeof staffAccessOkSchemaDefinition> {}
export const staffAccessOkSchema: StaffAccessOkSchema = staffAccessOkSchemaDefinition;

/**
 * A suspend approval needs every account's email typed, in any order, separated by lines,
 * spaces or commas (ADR-209, decisions 6 and 12). An account with no email cannot be confirmed.
 */
export function accountEmailsMatch({
  typed,
  actual,
}: {
  typed: string | undefined;
  actual: readonly (string | null)[];
}): boolean {
  if (typed === undefined || actual.length === 0) return false;
  const wanted = new Set<string>();
  for (const email of actual) {
    if (email === null) return false;
    wanted.add(email.trim().toLowerCase());
  }
  const given = new Set(
    typed
      .split(/[\s,;]+/)
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );
  return given.size === wanted.size && [...wanted].every((email) => given.has(email));
}

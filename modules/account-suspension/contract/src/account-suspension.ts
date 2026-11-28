/**
 * The shapes of an account suspension (ADR-209): who asked, what changed, and what was left for a
 * person because another member shares the organization.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import {
  passkeyAssertionOptionsSchema,
  passkeyAssertionResponseSchema,
} from "@langwatch/auth-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

export const ACCOUNT_SUSPENSION_REASON_MAX_LENGTH = 500;

/** The audit actions a suspension and its lift write on the person. */
export const ACCOUNT_SUSPENDED_AUDIT_ACTION = "accountSuspension.suspended" as const;
export const ACCOUNT_SUSPENSION_LIFTED_AUDIT_ACTION = "accountSuspension.lifted" as const;

/** The steps a suspension runs, in order; a failed one is named on the row. */
export const ACCOUNT_SUSPENSION_STEPS = [
  "hold",
  "account",
  "api_keys",
  "virtual_keys",
  "runners",
  "triggers",
  "memberships",
  "audit",
] as const;
export const accountSuspensionStepSchema = z.enum(ACCOUNT_SUSPENSION_STEPS);
export type AccountSuspensionStep = z.infer<typeof accountSuspensionStepSchema>;

export const accountSuspensionStatusSchema = z.enum(["suspending", "active", "lifted"]);
export type AccountSuspensionStatus = z.infer<typeof accountSuspensionStatusSchema>;

export const accountSuspensionReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(ACCOUNT_SUSPENSION_REASON_MAX_LENGTH);

/** Who ran it: an operator in Ops, or an operator's agent their passkey approved (ADR-202). */
const accountSuspensionActorSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("operator"), operatorUserId: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal("agent"),
      /** The operator whose passkey approved the agent's request. */
      operatorUserId: z.string().min(1),
      requesterId: z.string().min(1),
      requesterName: z.string(),
      requestId: z.string().min(1),
    })
    .strict(),
]);
export interface AccountSuspensionActorSchema extends Named<
  typeof accountSuspensionActorSchemaDefinition
> {}
export const accountSuspensionActorSchema: AccountSuspensionActorSchema =
  accountSuspensionActorSchemaDefinition;
export type AccountSuspensionActor = z.infer<typeof accountSuspensionActorSchema>;

/** What one run changed; a rerun over a finished suspension counts zero everywhere. */
const accountSuspensionCountsSchemaDefinition = z
  .object({
    accountRetired: z.boolean(),
    memberships: z.number().int().nonnegative(),
    apiKeys: z.number().int().nonnegative(),
    virtualKeys: z.number().int().nonnegative(),
    triggers: z.number().int().nonnegative(),
    runners: z.number().int().nonnegative(),
    /** False where the deployment runs no per-project workflow runners. */
    runnersConfigured: z.boolean(),
  })
  .strict();
export interface AccountSuspensionCountsSchema extends Named<
  typeof accountSuspensionCountsSchemaDefinition
> {}
export const accountSuspensionCountsSchema: AccountSuspensionCountsSchema =
  accountSuspensionCountsSchemaDefinition;
export type AccountSuspensionCounts = z.infer<typeof accountSuspensionCountsSchema>;

/** An organization the person shares with another enabled member: left alone for a person. */
const sharedOrganizationSchemaDefinition = z
  .object({
    organizationId: z.string(),
    organizationName: z.string(),
    otherActiveMembers: z.number().int().nonnegative(),
    /** The first few other enabled members, so a second account of the same person shows. */
    otherMembers: z.array(z.object({ userId: z.string(), email: z.string().nullable() }).strict()),
    projects: z.number().int().nonnegative(),
  })
  .strict();
export interface SharedOrganizationSchema extends Named<
  typeof sharedOrganizationSchemaDefinition
> {}
export const sharedOrganizationSchema: SharedOrganizationSchema =
  sharedOrganizationSchemaDefinition;
export type SharedOrganization = z.infer<typeof sharedOrganizationSchema>;

const ownOrganizationSchemaDefinition = z
  .object({
    organizationId: z.string(),
    organizationName: z.string(),
    projects: z.number().int().nonnegative(),
  })
  .strict();
export interface OwnOrganizationSchema extends Named<typeof ownOrganizationSchemaDefinition> {}
export const ownOrganizationSchema: OwnOrganizationSchema = ownOrganizationSchemaDefinition;
export type OwnOrganization = z.infer<typeof ownOrganizationSchema>;

const accountSuspensionViewSchemaDefinition = z
  .object({
    id: z.string(),
    userId: z.string(),
    userEmail: z.string().nullable(),
    status: accountSuspensionStatusSchema,
    reason: z.string(),
    actor: accountSuspensionActorSchema,
    /** The steps the last run could not finish; empty once every step is done. */
    failedSteps: z.array(accountSuspensionStepSchema),
    counts: accountSuspensionCountsSchema,
    needsHuman: z.array(sharedOrganizationSchema),
    suspendedAt: z.string(),
    liftedAt: z.string().nullable(),
    liftedByUserId: z.string().nullable(),
    liftReason: z.string().nullable(),
  })
  .strict();
export interface AccountSuspensionViewSchema extends Named<
  typeof accountSuspensionViewSchemaDefinition
> {}
export const accountSuspensionViewSchema: AccountSuspensionViewSchema =
  accountSuspensionViewSchemaDefinition;
export type AccountSuspensionView = z.infer<typeof accountSuspensionViewSchema>;

/** What a suspension would change, read without changing anything. */
const accountSuspensionPreviewSchemaDefinition = z
  .object({
    userId: z.string(),
    userEmail: z.string().nullable(),
    userName: z.string().nullable(),
    ownOrganizations: z.array(ownOrganizationSchema),
    sharedOrganizations: z.array(sharedOrganizationSchema),
    openSuspension: accountSuspensionViewSchema.nullable(),
  })
  .strict();
export interface AccountSuspensionPreviewSchema extends Named<
  typeof accountSuspensionPreviewSchemaDefinition
> {}
export const accountSuspensionPreviewSchema: AccountSuspensionPreviewSchema =
  accountSuspensionPreviewSchemaDefinition;
export type AccountSuspensionPreview = z.infer<typeof accountSuspensionPreviewSchema>;

/** The answer of a run: the row, and what this run changed. */
const accountSuspensionResultSchemaDefinition = z
  .object({
    suspension: accountSuspensionViewSchema,
    changed: accountSuspensionCountsSchema,
  })
  .strict();
export interface AccountSuspensionResultSchema extends Named<
  typeof accountSuspensionResultSchemaDefinition
> {}
export const accountSuspensionResultSchema: AccountSuspensionResultSchema =
  accountSuspensionResultSchemaDefinition;
export type AccountSuspensionResult = z.infer<typeof accountSuspensionResultSchema>;

/** What an unsuspend gives back, and what stays off by design. */
export const ACCOUNT_SUSPENSION_STAYS_OFF = [
  "api_keys",
  "virtual_keys",
  "browser_sessions",
  "cli_logins",
  "triggers",
] as const;

const accountUnsuspensionResultSchemaDefinition = z
  .object({
    suspension: accountSuspensionViewSchema,
    accountReactivated: z.boolean(),
    membershipsRestored: z.number().int().nonnegative(),
    /** A membership the organization would not take back, e.g. no free seat. */
    membershipsNotRestored: z.array(z.object({ organizationId: z.string(), code: z.string() })),
    runnersResumed: z.number().int().nonnegative(),
    /** Restore steps that failed; the suspension is lifted either way, and each is logged. */
    failedSteps: z.array(accountSuspensionStepSchema),
    staysOff: z.array(z.enum(ACCOUNT_SUSPENSION_STAYS_OFF)),
  })
  .strict();
export interface AccountUnsuspensionResultSchema extends Named<
  typeof accountUnsuspensionResultSchemaDefinition
> {}
export const accountUnsuspensionResultSchema: AccountUnsuspensionResultSchema =
  accountUnsuspensionResultSchemaDefinition;
export type AccountUnsuspensionResult = z.infer<typeof accountUnsuspensionResultSchema>;

/* ---------- Ops page inputs ---------- */

const accountSuspensionUserInputSchemaDefinition = z
  .object({ userId: z.string().trim().min(1) })
  .strict();
export interface AccountSuspensionUserInputSchema extends Named<
  typeof accountSuspensionUserInputSchemaDefinition
> {}
export const accountSuspensionUserInputSchema: AccountSuspensionUserInputSchema =
  accountSuspensionUserInputSchemaDefinition;

/** What the operator signs: the action, the person and the reason. */
const accountSuspensionDecisionSchemaDefinition = z
  .object({
    action: z.enum(["suspend", "unsuspend"]),
    userId: z.string().trim().min(1),
    reason: accountSuspensionReasonSchema,
  })
  .strict();
export interface AccountSuspensionDecisionSchema extends Named<
  typeof accountSuspensionDecisionSchemaDefinition
> {}
export const accountSuspensionDecisionSchema: AccountSuspensionDecisionSchema =
  accountSuspensionDecisionSchemaDefinition;
export type AccountSuspensionDecision = z.infer<typeof accountSuspensionDecisionSchema>;

const accountSuspensionSignedDecisionSchemaDefinition = z
  .object({
    ...accountSuspensionDecisionSchemaDefinition.shape,
    /** The moment the server issued with the ceremony; the signature covers it. */
    issuedAtMs: z.number().int().nonnegative(),
    assertion: passkeyAssertionResponseSchema,
  })
  .strict();
export interface AccountSuspensionSignedDecisionSchema extends Named<
  typeof accountSuspensionSignedDecisionSchemaDefinition
> {}
export const accountSuspensionSignedDecisionSchema: AccountSuspensionSignedDecisionSchema =
  accountSuspensionSignedDecisionSchemaDefinition;
export type AccountSuspensionSignedDecision = z.infer<typeof accountSuspensionSignedDecisionSchema>;

/** How long a signed decision stays good after the server issued its moment. */
export const ACCOUNT_SUSPENSION_DECISION_TTL_MS = 5 * 60 * 1000;

/** The ceremony, and the moment the server issued it, which the signed decision sends back. */
const accountSuspensionCeremonySchemaDefinition = z
  .object({ options: passkeyAssertionOptionsSchema, issuedAtMs: z.number().int() })
  .strict();
export interface AccountSuspensionCeremonySchema extends Named<
  typeof accountSuspensionCeremonySchemaDefinition
> {}
export const accountSuspensionCeremonySchema: AccountSuspensionCeremonySchema =
  accountSuspensionCeremonySchemaDefinition;
export type AccountSuspensionCeremony = z.infer<typeof accountSuspensionCeremonySchema>;

const accountSuspensionDecidedSchemaDefinition = z.discriminatedUnion("action", [
  z.object({ action: z.literal("suspend"), result: accountSuspensionResultSchema }),
  z.object({ action: z.literal("unsuspend"), result: accountUnsuspensionResultSchema }),
]);
export interface AccountSuspensionDecidedSchema extends Named<
  typeof accountSuspensionDecidedSchemaDefinition
> {}
export const accountSuspensionDecidedSchema: AccountSuspensionDecidedSchema =
  accountSuspensionDecidedSchemaDefinition;
export type AccountSuspensionDecided = z.infer<typeof accountSuspensionDecidedSchema>;

const accountSuspensionListSchemaDefinition = z
  .object({ hasPasskey: z.boolean(), suspensions: z.array(accountSuspensionViewSchema) })
  .strict();
export interface AccountSuspensionListSchema extends Named<
  typeof accountSuspensionListSchemaDefinition
> {}
export const accountSuspensionListSchema: AccountSuspensionListSchema =
  accountSuspensionListSchemaDefinition;
export type AccountSuspensionList = z.infer<typeof accountSuspensionListSchema>;

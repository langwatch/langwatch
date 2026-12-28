import { planSchema } from "@langwatch/entitlement-contract";
import type { Named } from "@langwatch/module";
import {
  licenseResourceLimitsShape,
  licenseSeatsShape,
  planPublishingShape,
} from "@langwatch/plans";
import { z } from "zod";

import type { LicenseError, PlanInfo } from "./license-constants.ts";

/**
 * Plan limits embedded within a license (the signed payload).
 */
const licensePlanLimitsSchemaDefinition = z.object({
  type: z.string(),
  name: z.string(),
  ...licenseSeatsShape,
  maxTeams: z.number().optional(),
  maxProjects: z.number().optional(),
  maxMessagesPerMonth: z.number(),
  // evaluationsCredit kept optional for backward compat: old signed licenses
  // include this field. Stripping it would change the JSON, breaking signature
  // verification. The field is otherwise unused (never enforced).
  evaluationsCredit: z.number().optional(),
  maxWorkflows: z.number().optional(),
  // New fields - optional for backward compatibility with existing signed licenses
  maxPrompts: z.number().optional(),
  maxEvaluators: z.number().optional(),
  maxScenarios: z.number().optional(),
  maxAgents: z.number().optional(),
  maxExperiments: z.number().optional(),
  maxOnlineEvaluations: z.number().optional(),
  maxDatasets: z.number().optional(),
  maxDashboards: z.number().optional(),
  maxCustomGraphs: z.number().optional(),
  maxAutomations: z.number().optional(),
  ...planPublishingShape,
  // Webhook endpoints platform: optional so licenses signed before the
  // feature existed keep validating; absent means false.
  webhookEndpointsEnabled: z.boolean().optional(),
  // Usage counting mode - optional for backward compatibility. Uses z.string()
  // (not z.enum) for forward compatibility so future values won't break old deployments.
  usageUnit: z.string().optional(),
});
export interface LicensePlanLimitsSchema extends Named<typeof licensePlanLimitsSchemaDefinition> {}
export const licensePlanLimitsSchema: LicensePlanLimitsSchema = licensePlanLimitsSchemaDefinition;

export type LicensePlanLimits = z.infer<typeof licensePlanLimitsSchema>;

/** Core license data structure (the payload that gets signed) */
const licenseDataSchemaDefinition = z.object({
  licenseId: z.string(),
  version: z.number(),
  organizationName: z.string(),
  email: z.string(),
  issuedAt: z.string(), // ISO 8601 date string
  expiresAt: z.string(), // ISO 8601 date string
  plan: licensePlanLimitsSchema,
  // The organization the key was issued for, and the only thing that stops a
  // signed key activating anywhere. LAST and optional on purpose: every key
  // issued before this field existed must still re-serialize to the exact
  // bytes it was signed over, so the position and the optionality are part of
  // the signature contract, not style.
  organizationId: z.string().optional(),
  // The LangWatch-hosted services this license may call (ADR-156, section 2).
  // Last and optional for the same reason `organizationId` is: a license signed
  // before it existed must re-serialize byte for byte. Absent means the install
  // calls nothing, which an air-gapped operator proves from the blob itself.
  connectServices: z.array(z.string()).optional(),
  // Signed by a haven dev stack's own key; a release build refuses it whatever key
  // signed it (specs/licensing/license-signing-key.feature). Last for the same reason.
  devStack: z.literal(true).optional(),
});
export interface LicenseDataSchema extends Named<typeof licenseDataSchemaDefinition> {}
export const licenseDataSchema: LicenseDataSchema = licenseDataSchemaDefinition;

export type LicenseData = z.infer<typeof licenseDataSchema>;

/** A license with its RSA signature */
const signedLicenseSchemaDefinition = z.object({
  data: licenseDataSchema,
  signature: z.string(), // Base64-encoded RSA-SHA256 signature
});
export interface SignedLicenseSchema extends Named<typeof signedLicenseSchemaDefinition> {}
export const signedLicenseSchema: SignedLicenseSchema = signedLicenseSchemaDefinition;

export type SignedLicense = z.infer<typeof signedLicenseSchema>;

const platformLicenseInspectionSchemaDefinition = z.discriminatedUnion("valid", [
  z.object({
    source: z.enum(["instance", "organization"]),
    organizationId: z.string().optional(),
    valid: z.literal(false),
    reason: z.enum(["invalid_format", "invalid_signature", "organization_mismatch"]),
  }),
  z.object({
    source: z.enum(["instance", "organization"]),
    organizationId: z.string().optional(),
    valid: z.literal(true),
    expiresAt: z.string(),
    organizationName: z.string(),
    expired: z.boolean(),
  }),
]);
export interface PlatformLicenseInspectionSchema extends Named<
  typeof platformLicenseInspectionSchemaDefinition
> {}
export const platformLicenseInspectionSchema: PlatformLicenseInspectionSchema =
  platformLicenseInspectionSchemaDefinition;

const platformLicenseAccessSchemaDefinition = z.object({
  allowed: z.boolean(),
  inspections: z.array(platformLicenseInspectionSchema),
});
export interface PlatformLicenseAccessSchema extends Named<
  typeof platformLicenseAccessSchemaDefinition
> {}
export const platformLicenseAccessSchema: PlatformLicenseAccessSchema =
  platformLicenseAccessSchemaDefinition;

/** Who the installation's licence speaks for when an SSO domain is claimed (D05 tier 2). */
const domainClaimLicenseAuthoritySchemaDefinition = z.object({
  /** Self-hosted, and the frozen single sign-on gate found a genuine licence. */
  authorizesDomainClaims: z.boolean(),
  /** Self-hosted with at most one organization, so its administrator runs the installation. */
  hostsSingleOrganization: z.boolean(),
  /** `sha256:` of the licence key that permits the platform; the key itself never leaves. */
  licenseDigests: z.array(z.string()),
});
export interface DomainClaimLicenseAuthoritySchema extends Named<
  typeof domainClaimLicenseAuthoritySchemaDefinition
> {}
export const domainClaimLicenseAuthoritySchema: DomainClaimLicenseAuthoritySchema =
  domainClaimLicenseAuthoritySchemaDefinition;

export type DomainClaimLicenseAuthority = z.infer<typeof domainClaimLicenseAuthoritySchema>;

export type PlatformLicenseInspection = z.infer<typeof platformLicenseInspectionSchema>;
export type PlatformLicenseAccess = z.infer<typeof platformLicenseAccessSchema>;

/** Compatibility aliases retained while callers migrate schema casing. */
export const LicensePlanLimitsSchema = licensePlanLimitsSchema;
export const LicenseDataSchema = licenseDataSchema;
export const SignedLicenseSchema = signedLicenseSchema;

/** Result of license validation */
export type ValidationResult =
  | {
      valid: true;
      licenseData: LicenseData;
      planInfo: PlanInfo;
    }
  | {
      valid: false;
      error: LicenseError;
    };

/** Where the license was installed: stored on the organization, or `LANGWATCH_LICENSE_KEY`. */
export type LicenseSource = "stored" | "environment";

/** License status for API responses - discriminated union for type safety */
type NoLicenseStatus = {
  hasLicense: false;
  valid: false;
};

/** License exists but is corrupted/unreadable - no metadata can be extracted */
type UnreadableLicenseStatus = {
  hasLicense: true;
  valid: false;
  corrupted: true;
};

/** Resource usage and limits for license status */
type LicenseResourceLimits = {
  currentMembers: number;
  maxMembers: number;
  currentMembersLite: number;
  maxMembersLite: number;
  currentMessagesPerMonth: number;
  maxMessagesPerMonth: number;
};

type InvalidLicenseStatus = {
  hasLicense: true;
  valid: false;
  corrupted?: false;
  /**
   * True when the license is one LangWatch signed and its term simply ended, false when the
   * signature does not check out. Only the first still meters seats, so the page needs the
   * distinction and cannot derive it from `expiresAt`, which an unsigned payload controls.
   */
  expired: boolean;
  /** A lapsed license that names a hosted service, so its renewal can still be collected. */
  connected?: boolean;
  plan: string;
  planName: string;
  expiresAt: string;
  organizationName: string;
  source?: LicenseSource;
} & LicenseResourceLimits;

type ValidLicenseStatus = {
  hasLicense: true;
  valid: true;
  plan: string;
  planName: string;
  expiresAt: string;
  organizationName: string;
  source?: LicenseSource;
  /** The license names a hosted service, so an admin can sync it on demand (ADR-156, section 6). */
  connected: boolean;
} & LicenseResourceLimits;

export type LicenseStatus =
  | NoLicenseStatus
  | UnreadableLicenseStatus
  | InvalidLicenseStatus
  | ValidLicenseStatus;

/** Result of storing a license */
export type StoreLicenseResult =
  | {
      success: true;
      planInfo: PlanInfo;
    }
  | {
      success: false;
      error: LicenseError;
    };

/** Result of removing a license */
export type RemoveLicenseResult = {
  /** Always true on success. Throws OrganizationNotFoundError if org doesn't exist. */
  removed: true;
};

const licenseMetadataShape = {
  plan: z.string(),
  planName: z.string(),
  expiresAt: z.string(),
  organizationName: z.string(),
  source: z.enum(["stored", "environment"]).optional(),
} as const;

/**
 * The license an organization is running on. Four answers, not optional
 * fields: no license, corrupted, unverifiable, or good — only the last two
 * carry seat/volume figures, since only they have a plan to measure against.
 */
export const licenseStatusSchema: z.ZodType<LicenseStatus> = z.union([
  z.object({ hasLicense: z.literal(false), valid: z.literal(false) }).strict(),
  z
    .object({ hasLicense: z.literal(true), valid: z.literal(false), corrupted: z.literal(true) })
    .strict(),
  z
    .object({
      hasLicense: z.literal(true),
      valid: z.literal(false),
      corrupted: z.literal(false).optional(),
      /**
       * True when LangWatch signed it and the term simply ended, false when the
       * signature does not check out. Only the first still meters seats.
       */
      expired: z.boolean(),
      connected: z.boolean().optional(),
      ...licenseMetadataShape,
      ...licenseResourceLimitsShape,
    })
    .strict(),
  z
    .object({
      hasLicense: z.literal(true),
      valid: z.literal(true),
      connected: z.boolean(),
      ...licenseMetadataShape,
      ...licenseResourceLimitsShape,
    })
    .strict(),
]);

/** Whether platform single sign-on is licensed here: Cloud always, self-hosted with a valid key. */
export const platformSsoLicenceSchema = z.enum(["licensed", "unlicensed"]);
export type PlatformSsoLicence = z.infer<typeof platformSsoLicenceSchema>;

/** Why a deployment configured for single sign-on is not using it. */
const ssoGateStatusSchemaDefinition = z
  .object({
    configuredProvider: z.string().nullable(),
    licensed: z.boolean(),
    mounted: z.boolean(),
  })
  .strict();
export interface SsoGateStatusSchema extends Named<typeof ssoGateStatusSchemaDefinition> {}
export const ssoGateStatusSchema: SsoGateStatusSchema = ssoGateStatusSchemaDefinition;

/**
 * `mounted` is reported apart from `licensed` because the two are fixed in
 * different places: one by activating a license, the other by correcting the
 * provider name or its client credentials.
 */
export type SsoGateStatus = z.infer<typeof ssoGateStatusSchema>;

/** A pasted key was accepted, with the plan it resolved to. */
const licenseUploadedSchemaDefinition = z
  .object({ success: z.literal(true), planInfo: planSchema })
  .strict();
export interface LicenseUploadedSchema extends Named<typeof licenseUploadedSchemaDefinition> {}
export const licenseUploadedSchema: LicenseUploadedSchema = licenseUploadedSchemaDefinition;

/** A key was dropped, returning the organization to the free tier. */
const licenseRemovedSchemaDefinition = z
  .object({ success: z.literal(true), removed: z.literal(true) })
  .strict();
export interface LicenseRemovedSchema extends Named<typeof licenseRemovedSchemaDefinition> {}
export const licenseRemovedSchema: LicenseRemovedSchema = licenseRemovedSchemaDefinition;

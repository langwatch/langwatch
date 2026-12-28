/**
 * What the data-privacy settings page reads, as a portable shape. The
 * browser may import no server package, so the wire shape lives here —
 * the same parser the tRPC declaration publishes, so they cannot drift.
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import { piiModelFinancingSchema } from "./data-privacy.pii-financing.ts";
import {
  customAttributeRuleSchema,
  dataPrivacyConfigSchema,
  DATA_PRIVACY_SCOPE_TYPES,
  resolvedDataPrivacySchema,
} from "./data-privacy.ts";

/** A rule as read: its attribute patterns may pass this release's own limits (ADR-278). */
const readConfigSchema = dataPrivacyConfigSchema.safeExtend({
  customAttributes: z
    .array(customAttributeRuleSchema.safeExtend({ pattern: z.string() }))
    .optional(),
});

/** One stored rule: a scope, whether it covers personal projects, its config. */
const dataPrivacyRuleSchemaDefinition = z
  .object({
    scopeType: z.enum(DATA_PRIVACY_SCOPE_TYPES),
    scopeId: z.string(),
    name: z.string(),
    personalOnly: z.boolean(),
    config: readConfigSchema,
  })
  .strict();
export interface DataPrivacyRuleSchema extends Named<typeof dataPrivacyRuleSchemaDefinition> {}
export const dataPrivacyRuleSchema: DataPrivacyRuleSchema = dataPrivacyRuleSchemaDefinition;
export type DataPrivacyRule = z.infer<typeof dataPrivacyRuleSchema>;

const namedScopeSchema = z.object({ id: z.string(), name: z.string() }).strict();

/**
 * The scopes the caller may write a rule at, RBAC-filtered by the server.
 * Every list empty means the caller may read the page and change nothing —
 * which hides the add and edit controls.
 */
const dataPrivacyScopeAvailableSchemaDefinition = z
  .object({
    organization: namedScopeSchema.nullable(),
    departments: z.array(namedScopeSchema),
    teams: z.array(namedScopeSchema),
    projects: z.array(z.object({ id: z.string(), name: z.string(), teamId: z.string() }).strict()),
  })
  .strict();
export interface DataPrivacyScopeAvailableSchema extends Named<
  typeof dataPrivacyScopeAvailableSchemaDefinition
> {}
export const dataPrivacyScopeAvailableSchema: DataPrivacyScopeAvailableSchema =
  dataPrivacyScopeAvailableSchemaDefinition;
export type DataPrivacyScopeAvailable = z.infer<typeof dataPrivacyScopeAvailableSchema>;

/** The choices the restrict-audience picker offers beyond the built-in roles. */
const dataPrivacyAudienceOptionsSchemaDefinition = z
  .object({
    /**
     * The organization's custom RBAC groups (created on the enterprise plan; an
     * organization without any sees the group control empty and disabled).
     */
    groups: z.array(namedScopeSchema),
    /**
     * ADR-208: the organization's live API keys a rule's audience may name, by the names their
     * owners gave them. Empty for a caller who may edit no rule here.
     */
    apiKeys: z.array(namedScopeSchema),
    /** Whether the caller may add a key a rule does not name yet: an organization admin. */
    canAddApiKeys: z.boolean(),
    /** Set when api-key could not list the keys: a key not in `apiKeys` may still be live. */
    apiKeysUnavailable: z.literal(true).optional(),
  })
  .strict();
export interface DataPrivacyAudienceOptionsSchema extends Named<
  typeof dataPrivacyAudienceOptionsSchemaDefinition
> {}
export const dataPrivacyAudienceOptionsSchema: DataPrivacyAudienceOptionsSchema =
  dataPrivacyAudienceOptionsSchemaDefinition;
export type DataPrivacyAudienceOptions = z.infer<typeof dataPrivacyAudienceOptionsSchema>;

/**
 * The Strict free allowance a free organisation on Cloud is shown (ADR 002): its whole allowance
 * and what is left, both in nano USD; `none` where it does not apply.
 */
const piiStrictFreeAllowanceShownSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("free"),
    allowanceNanoUsd: z.number().int().nonnegative(),
    leftNanoUsd: z.number().int().nonnegative(),
  }),
]);
export interface PiiStrictFreeAllowanceShownSchema extends Named<
  typeof piiStrictFreeAllowanceShownSchemaDefinition
> {}
export const piiStrictFreeAllowanceShownSchema: PiiStrictFreeAllowanceShownSchema =
  piiStrictFreeAllowanceShownSchemaDefinition;
export type PiiStrictFreeAllowanceShown = z.infer<typeof piiStrictFreeAllowanceShownSchema>;

/** Everything one render of the data-privacy settings page is built from. */
const dataPrivacySnapshotSchemaDefinition = z
  .object({
    /** The project the page was opened from; null for the organization read with no project. */
    projectId: z.string().nullable(),
    /** The effective policy, every field populated by the cascade or the default. */
    effective: resolvedDataPrivacySchema,
    /**
     * The baseline a project in this team inherits before its own and its
     * department's rules: the cascade stopping at the TEAM tier. Null for a
     * personal-account project that has no team or organization.
     */
    effectiveTeam: resolvedDataPrivacySchema.nullable(),
    /**
     * The same team baseline for every team the caller may write a rule in or under, by team
     * id, so a rule picked for another team's project shows what it would inherit.
     */
    effectiveTeams: z.record(z.string(), resolvedDataPrivacySchema),
    /**
     * What a rule at each project the caller may write in inherits, by project id: its own
     * cascade above the PROJECT tier, department and personal-project rules included.
     */
    effectiveProjects: z.record(z.string(), resolvedDataPrivacySchema),
    /**
     * The organization-wide baseline: only ORGANIZATION rules and the platform
     * defaults. Null for a personal-account project that has no organization.
     */
    effectiveOrganization: resolvedDataPrivacySchema.nullable(),
    /** Rule rows the caller can read, one per (scope, personalOnly). */
    rules: z.array(dataPrivacyRuleSchema),
    /** Scopes the caller can write to (RBAC-filtered), for the chip picker. */
    available: dataPrivacyScopeAvailableSchema,
    /** Choices for the restrict-audience picker. */
    audienceOptions: dataPrivacyAudienceOptionsSchema,
    /**
     * Whether an organization admin accepted the PII Redaction Model's price. Until then a priced
     * Cloud organization's Strict runs the rule-based detector, unbilled (ADR-201 decision 15).
     * False for a personal-account project, which has no organization to accept it.
     */
    piiRedactionModelAccepted: z.boolean(),
    /** The Strict free allowance shown to a free organisation on Cloud (ADR 002). */
    piiStrictFreeAllowance: piiStrictFreeAllowanceShownSchema,
    /** Whether LangWatch pays for the organization's PII model; absent reads as `none`. */
    piiModelFinancing: piiModelFinancingSchema.optional(),
  })
  .strict();
export interface DataPrivacySnapshotSchema extends Named<
  typeof dataPrivacySnapshotSchemaDefinition
> {}
export const dataPrivacySnapshotSchema: DataPrivacySnapshotSchema =
  dataPrivacySnapshotSchemaDefinition;
export type DataPrivacySnapshot = z.infer<typeof dataPrivacySnapshotSchema>;

/**
 * Every `dataPrivacy.*` procedure: read the snapshot a project's privacy
 * screen renders, write a rule at one (scope, personalOnly) target, or
 * remove it so the next tier applies again.
 */

import { defineTrpcContract, type Named } from "@langwatch/module";
import { z } from "zod";

import { dataPrivacySnapshotSchema } from "./data-privacy.snapshot.ts";
import {
  DATA_PRIVACY_SCOPE_TYPES,
  dataPrivacyConfigSchema,
  dataPrivacyPiiRedactionLevelSchema,
  dataPrivacyPolicySchema,
  type DataPrivacyScopeType,
} from "./data-privacy.ts";

/** The project every privacy procedure is opened from. */
const dataPrivacyProjectScopeSchemaDefinition = z.object({ projectId: z.string() });
export interface DataPrivacyProjectScopeSchema extends Named<
  typeof dataPrivacyProjectScopeSchemaDefinition
> {}
export const dataPrivacyProjectScopeSchema: DataPrivacyProjectScopeSchema =
  dataPrivacyProjectScopeSchemaDefinition;

/** The organization an organization-wide act names, and the door authorizes. */
const dataPrivacyOrganizationInputSchemaDefinition = z.object({ organizationId: z.string() });
export interface DataPrivacyOrganizationInputSchema extends Named<
  typeof dataPrivacyOrganizationInputSchemaDefinition
> {}
export const dataPrivacyOrganizationInputSchema: DataPrivacyOrganizationInputSchema =
  dataPrivacyOrganizationInputSchemaDefinition;

/** The (tier, id) pair a rule hangs on, in the tiers the contract enumerates. */
const dataPrivacyScopeInputSchemaDefinition = z
  .object({
    scopeType: z.enum(DATA_PRIVACY_SCOPE_TYPES),
    scopeId: z.string().min(1),
  })
  .strict();
export interface DataPrivacyScopeInputSchema extends Named<
  typeof dataPrivacyScopeInputSchemaDefinition
> {}
export const dataPrivacyScopeInputSchema: DataPrivacyScopeInputSchema =
  dataPrivacyScopeInputSchemaDefinition;

/**
 * Only an organization or department rule has a personal-only twin; the cascade never reads
 * one at a team or project, so a write there would be stored and have no effect.
 */
export function personalOnlyFitsScope(target: {
  scope: { scopeType: DataPrivacyScopeType };
  personalOnly: boolean;
}): boolean {
  return (
    !target.personalOnly ||
    target.scope.scopeType === "ORGANIZATION" ||
    target.scope.scopeType === "DEPARTMENT"
  );
}

/** The refusal every rule target schema raises when `personalOnly` sits below a department. */
export const PERSONAL_ONLY_SCOPE_REFUSAL = {
  message: "personalOnly is only valid for an ORGANIZATION or DEPARTMENT scope",
  path: ["personalOnly"],
};

const dataPrivacyScopeTargetInputSchemaDefinition = z
  .object({
    ...dataPrivacyProjectScopeSchema.shape,
    scope: dataPrivacyScopeInputSchema,
    personalOnly: z.boolean(),
  })
  .strict()
  .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL);
export interface DataPrivacyScopeTargetInputSchema extends Named<
  typeof dataPrivacyScopeTargetInputSchemaDefinition
> {}
export const dataPrivacyScopeTargetInputSchema: DataPrivacyScopeTargetInputSchema =
  dataPrivacyScopeTargetInputSchemaDefinition;

/** A rule target anchored to the organization itself, for a page or a key with no project. */
const dataPrivacyOrganizationScopeTargetInputSchemaDefinition = z
  .object({
    ...dataPrivacyOrganizationInputSchema.shape,
    scope: dataPrivacyScopeInputSchema,
    personalOnly: z.boolean(),
  })
  .strict()
  .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL);
export interface DataPrivacyOrganizationScopeTargetInputSchema extends Named<
  typeof dataPrivacyOrganizationScopeTargetInputSchemaDefinition
> {}
export const dataPrivacyOrganizationScopeTargetInputSchema: DataPrivacyOrganizationScopeTargetInputSchema =
  dataPrivacyOrganizationScopeTargetInputSchemaDefinition;

/**
 * An organization admin accepts paying for the PII model LangWatch financed until now, which a
 * PII change on such an organization needs (pii-model-financing.feature). Ignored otherwise.
 */
const acceptsPaidPii = { acceptPaidPii: z.boolean().optional() };

export const dataPrivacyTrpc = defineTrpcContract("dataPrivacy")
  /**
   * The privacy settings snapshot for one project: the effective policy,
   * readable rules by scope, and writable scopes. RBAC-filters at each
   * tier, so a wider read gate would not widen the answer.
   */
  .query("getSnapshot")
  .withInput(dataPrivacyProjectScopeSchema)
  .withOutput(dataPrivacySnapshotSchema)

  /**
   * Write the rule at one target, authorized on the TARGET scope (not the
   * project named): ORGANIZATION/DEPARTMENT need `organization:manage`, TEAM
   * `team:manage`, PROJECT `project:manage` — so no member can push a rule up.
   */
  .mutation("setForScope")
  .withInput(
    z
      .object({
        ...dataPrivacyScopeTargetInputSchema.shape,
        ...acceptsPaidPii,
        config: dataPrivacyConfigSchema,
      })
      .strict()
      .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL),
  )
  .withOutput(dataPrivacyPolicySchema)

  /** Remove the rule at one target; the next tier up then applies. */
  .mutation("removeForScope")
  .withInput(
    z
      .object({ ...dataPrivacyScopeTargetInputSchema.shape, ...acceptsPaidPii })
      .strict()
      .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL),
  )

  /**
   * An organization admin accepts the PII Redaction Model's price for the organization, which
   * Strict needs on Cloud before it runs, and is billed, on the model (ADR-201 decision 15).
   */
  /** The organization's settings with no project in scope: its baseline, rules and pickers. */
  .query("getOrganizationSnapshot")
  .withInput(dataPrivacyOrganizationInputSchema)
  .withOutput(dataPrivacySnapshotSchema)

  /** Writes the rule at one target of this organization, asked at the target's own tier. */
  .mutation("setForOrganizationScope")
  .withInput(
    z
      .object({
        ...dataPrivacyOrganizationScopeTargetInputSchema.shape,
        ...acceptsPaidPii,
        config: dataPrivacyConfigSchema,
      })
      .strict()
      .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL),
  )
  .withOutput(dataPrivacyPolicySchema)

  /** Removes the rule at one target of this organization; the next tier up then applies. */
  .mutation("removeForOrganizationScope")
  .withInput(
    z
      .object({ ...dataPrivacyOrganizationScopeTargetInputSchema.shape, ...acceptsPaidPii })
      .strict()
      .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL),
  )

  .mutation("acceptPiiRedactionModel")
  .withInput(dataPrivacyOrganizationInputSchema)

  /** The level the project's PII is redacted at, which the evaluator editor's PII note reads. */
  .query("getPiiRedactionLevel")
  .withInput(dataPrivacyProjectScopeSchema)
  .withOutput(z.object({ level: dataPrivacyPiiRedactionLevelSchema }))

  /** Turns the project's PII redaction on at Essential where it is off; answers the level after. */
  .mutation("turnOnPiiRedaction")
  .withInput(dataPrivacyProjectScopeSchema)
  .withOutput(z.object({ level: dataPrivacyPiiRedactionLevelSchema }))
  .build();

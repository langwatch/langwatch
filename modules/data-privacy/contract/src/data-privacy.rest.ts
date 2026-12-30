/**
 * The wire shapes the `/api/data-privacy` REST family publishes to an organization key:
 * the organization's rules, a write or removal at one scope target, and a project's
 * effective policy. Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  dataPrivacyScopeInputSchema,
  PERSONAL_ONLY_SCOPE_REFUSAL,
  personalOnlyFitsScope,
} from "./data-privacy.trpc.ts";
import { dataPrivacyConfigSchema, dataPrivacyPolicySchema } from "./data-privacy.ts";

/** What `GET /rules` answers: every rule the organization stores, at every scope. */
const dataPrivacyRestRuleListSchemaDefinition = z.object({
  rules: z.array(dataPrivacyPolicySchema),
});
export interface DataPrivacyRestRuleListSchema extends Named<
  typeof dataPrivacyRestRuleListSchemaDefinition
> {}
export const dataPrivacyRestRuleListSchema: DataPrivacyRestRuleListSchema =
  dataPrivacyRestRuleListSchemaDefinition;

const dataPrivacyRestRuleTargetShape = {
  scope: dataPrivacyScopeInputSchema,
  personalOnly: z
    .boolean()
    .default(false)
    .describe(
      "Selects the personal-only rule at the scope, which applies to personal projects only. It is a separate rule from the shared one at the same scope. Only valid for an ORGANIZATION or DEPARTMENT scope.",
    ),
};

/** The (scope, personalOnly) target a rule hangs on; personalOnly defaults to false. */
const dataPrivacyRestRuleTargetSchemaDefinition = z
  .object(dataPrivacyRestRuleTargetShape)
  .strict()
  .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL);
export interface DataPrivacyRestRuleTargetSchema extends Named<
  typeof dataPrivacyRestRuleTargetSchemaDefinition
> {}
export const dataPrivacyRestRuleTargetSchema: DataPrivacyRestRuleTargetSchema =
  dataPrivacyRestRuleTargetSchemaDefinition;

/** What `PUT /rules` takes: the target and the whole rule, which replaces any rule there. */
const dataPrivacyRestPutRuleSchemaDefinition = z
  .object({ ...dataPrivacyRestRuleTargetShape, config: dataPrivacyConfigSchema })
  .strict()
  .refine(personalOnlyFitsScope, PERSONAL_ONLY_SCOPE_REFUSAL);
export interface DataPrivacyRestPutRuleSchema extends Named<
  typeof dataPrivacyRestPutRuleSchemaDefinition
> {}
export const dataPrivacyRestPutRuleSchema: DataPrivacyRestPutRuleSchema =
  dataPrivacyRestPutRuleSchemaDefinition;

const dataPrivacyRestRemovedSchemaDefinition = z.object({ success: z.literal(true) });
export interface DataPrivacyRestRemovedSchema extends Named<
  typeof dataPrivacyRestRemovedSchemaDefinition
> {}
export const dataPrivacyRestRemovedSchema: DataPrivacyRestRemovedSchema =
  dataPrivacyRestRemovedSchemaDefinition;

const dataPrivacyRestProjectParamsSchemaDefinition = z.object({ projectId: z.string().min(1) });
export interface DataPrivacyRestProjectParamsSchema extends Named<
  typeof dataPrivacyRestProjectParamsSchemaDefinition
> {}
export const dataPrivacyRestProjectParamsSchema: DataPrivacyRestProjectParamsSchema =
  dataPrivacyRestProjectParamsSchemaDefinition;

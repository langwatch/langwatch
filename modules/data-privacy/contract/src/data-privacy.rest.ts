/**
 * The wire shapes the `/api/data-privacy` REST family publishes to an organization key:
 * the organization's rules, a write or removal at one scope target, and a project's
 * effective policy. Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { dataPrivacyScopeInputSchema } from "./data-privacy.trpc.ts";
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

/** The (scope, personalOnly) target a rule hangs on; personalOnly defaults to false. */
const dataPrivacyRestRuleTargetSchemaDefinition = z.object({
  scope: dataPrivacyScopeInputSchema,
  personalOnly: z.boolean().default(false),
});
export interface DataPrivacyRestRuleTargetSchema extends Named<
  typeof dataPrivacyRestRuleTargetSchemaDefinition
> {}
export const dataPrivacyRestRuleTargetSchema: DataPrivacyRestRuleTargetSchema =
  dataPrivacyRestRuleTargetSchemaDefinition;

/** What `PUT /rules` takes: the target and the whole rule, which replaces any rule there. */
const dataPrivacyRestPutRuleSchemaDefinition = z.object({
  ...dataPrivacyRestRuleTargetSchema.shape,
  config: dataPrivacyConfigSchema,
});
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

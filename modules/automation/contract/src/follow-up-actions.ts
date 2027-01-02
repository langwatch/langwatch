/**
 * Follow-up actions: triggers whose monitorId names an online evaluation, read, described and
 * saved as one set by the evaluation editor. Spec: specs/follow-up-actions.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { automationApiActionParamsSchema } from "./automation.trpc-schemas.ts";
import { triggerMatchPlanSchema } from "./trigger-match-plan.ts";
import {
  notificationCadenceSchema,
  triggerActionSchema,
  triggerTemplateDraftSchema,
  type TriggerAction,
} from "./trigger.ts";
import { valueAlertRuleWireSchema } from "./value-alert.ts";

/** What another project can use as it is; Slack, datasets and queues belong to the source. */
export const PORTABLE_FOLLOW_UP_ACTIONS: ReadonlySet<TriggerAction> = new Set<TriggerAction>([
  "SEND_EMAIL",
  "SEND_WEBHOOK",
  "ADD_LABEL",
]);

/** What an "Add to dataset" follow-up's own statement selects; a reason needs trace output. */
export const FOLLOW_UP_DATASET_COLUMNS = ["TraceId", "Passed", "Score", "Label", "Reason"] as const;

/** One evaluation's follow-up actions in one project. */
const automationApiFollowUpScopeSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
});
export interface AutomationApiFollowUpScopeSchema extends Named<
  typeof automationApiFollowUpScopeSchemaDefinition
> {}
export const automationApiFollowUpScopeSchema: AutomationApiFollowUpScopeSchema =
  automationApiFollowUpScopeSchemaDefinition;
export type AutomationApiFollowUpScope = z.infer<typeof automationApiFollowUpScopeSchema>;

/** How many live follow-up actions an evaluation has. */
const automationFollowUpCountSchemaDefinition = z.object({ count: z.number().int().min(0) });
export interface AutomationFollowUpCountSchema extends Named<
  typeof automationFollowUpCountSchemaDefinition
> {}
export const automationFollowUpCountSchema: AutomationFollowUpCountSchema =
  automationFollowUpCountSchemaDefinition;

/** What the project's privacy rules keep out of a follow-up's dataset rows. */
const automationFollowUpPrivacySchemaDefinition = z.object({
  /** Any restricted trace content or attribute leaves the evaluation's variables empty. */
  hidesVariables: z.boolean(),
  /** A hidden trace input leaves its column empty. */
  hidesInput: z.boolean(),
  /** A hidden trace output leaves its column and the result's reason empty. */
  hidesOutput: z.boolean(),
});
export interface AutomationFollowUpPrivacySchema extends Named<
  typeof automationFollowUpPrivacySchemaDefinition
> {}
export const automationFollowUpPrivacySchema: AutomationFollowUpPrivacySchema =
  automationFollowUpPrivacySchemaDefinition;
export type AutomationFollowUpPrivacy = z.infer<typeof automationFollowUpPrivacySchema>;

/** A statement to describe while the author types; monitorId checks it names that evaluation. */
const automationApiDescribeQueryInputSchemaDefinition = z.object({
  projectId: z.string(),
  query: z.string(),
  monitorId: z.string().nullable().optional(),
});
export interface AutomationApiDescribeQueryInputSchema extends Named<
  typeof automationApiDescribeQueryInputSchemaDefinition
> {}
export const automationApiDescribeQueryInputSchema: AutomationApiDescribeQueryInputSchema =
  automationApiDescribeQueryInputSchemaDefinition;
export type AutomationApiDescribeQueryInput = z.infer<typeof automationApiDescribeQueryInputSchema>;

/** Why a statement cannot be a trigger query: the parser codes, `unavailable`, `unsupported_*`. */
const triggerQueryIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  at: z.object({ line: z.number(), column: z.number() }).optional(),
});

/** A parse-only answer: the plan a save would store, or the issues it would be refused for. */
const triggerQueryDescriptionSchemaDefinition = z.discriminatedUnion("valid", [
  z.object({
    valid: z.literal(true),
    plan: triggerMatchPlanSchema,
    selections: z.array(z.object({ text: z.string(), alias: z.string().nullable() })),
  }),
  z.object({ valid: z.literal(false), issues: z.array(triggerQueryIssueSchema).min(1) }),
]);
export interface TriggerQueryDescriptionSchema extends Named<
  typeof triggerQueryDescriptionSchemaDefinition
> {}
export const triggerQueryDescriptionSchema: TriggerQueryDescriptionSchema =
  triggerQueryDescriptionSchemaDefinition;
export type TriggerQueryDescription = z.infer<typeof triggerQueryDescriptionSchema>;

/** One action of the set: keep a stored one as it is, or save one (create without triggerId). */
const followUpActionDraftSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("keep"), triggerId: z.string().min(1) }),
  z.object({
    kind: z.literal("save"),
    triggerId: z.string().min(1).optional(),
    name: z.string().min(1),
    action: triggerActionSchema,
    query: z.string().min(1),
    valueAlert: valueAlertRuleWireSchema.optional(),
    actionParams: automationApiActionParamsSchema,
    templates: triggerTemplateDraftSchema.optional(),
    notificationCadence: notificationCadenceSchema.optional(),
    active: z.boolean().optional(),
    /** A live action of the evaluation this one replaces, left out of the set; secrets carry. */
    replaces: z.string().min(1).optional(),
  }),
]);

/** The whole set of an evaluation's follow-up actions; any live one left unnamed is removed. */
const automationApiSaveFollowUpActionsInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  actions: z.array(followUpActionDraftSchema),
  /** The live actions the writer read; one saved since by someone else is kept. All when absent. */
  seen: z.array(z.string().min(1)).optional(),
});
export interface AutomationApiSaveFollowUpActionsInputSchema extends Named<
  typeof automationApiSaveFollowUpActionsInputSchemaDefinition
> {}
export const automationApiSaveFollowUpActionsInputSchema: AutomationApiSaveFollowUpActionsInputSchema =
  automationApiSaveFollowUpActionsInputSchemaDefinition;
export type AutomationApiSaveFollowUpActionsInput = z.infer<
  typeof automationApiSaveFollowUpActionsInputSchema
>;
export type FollowUpActionDraft = AutomationApiSaveFollowUpActionsInput["actions"][number];

/** A replicated evaluation's copy of its source's follow-up actions; actorId may be a system id. */
const automationApiCopyFollowUpActionsInputSchemaDefinition = z.object({
  sourceProjectId: z.string().min(1),
  sourceMonitorId: z.string().min(1),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  actorId: z.string().min(1),
});
export interface AutomationApiCopyFollowUpActionsInputSchema extends Named<
  typeof automationApiCopyFollowUpActionsInputSchemaDefinition
> {}
export const automationApiCopyFollowUpActionsInputSchema: AutomationApiCopyFollowUpActionsInputSchema =
  automationApiCopyFollowUpActionsInputSchemaDefinition;
export type AutomationApiCopyFollowUpActionsInput = z.infer<
  typeof automationApiCopyFollowUpActionsInputSchema
>;

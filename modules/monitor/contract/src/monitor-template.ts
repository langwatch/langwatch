/**
 * Turning evaluator templates on as online evaluations: the request, what it created and the
 * span names a template's span slot is filled from. Behind release_online_evaluations_editor.
 * ADR-265.
 */
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { MonitorEndRule } from "./monitor-query.ts";

/** The most templates one Turn on creates. */
export const MONITOR_TEMPLATES_PER_REQUEST = 20;
/** The daily cap each online evaluation turned on from a template starts with, in USD. */
export const TEMPLATE_DAILY_CAP_USD = 1;
/** How far back the span names a span slot is filled from are read. */
export const TEMPLATE_SPAN_NAME_DAYS = 7;
/** The end rule a conversation-level template starts with: the attribute or 30 quiet minutes. */
export const TEMPLATE_END_RULE: MonitorEndRule = {
  onEndedAttribute: true,
  alsoEndsWhen: null,
  quietMinutes: 30,
};

const templatePickSchema = z
  .object({
    templateId: z.string().min(1).max(64),
    /** Fills the template's span slot; required when the template names a span. */
    span: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

const monitorApplyTemplatesInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    templates: z.array(templatePickSchema).min(1).max(MONITOR_TEMPLATES_PER_REQUEST),
    /** The models the judges run on; LangWatch's defaults when left out. */
    models: z
      .object({
        llmJudge: z.string().min(1).optional(),
        decision: z
          .string()
          .min(1)
          .refine(isDecisionModelId, {
            message: "Name a decision model, such as langwatch/instant-evals.",
          })
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export interface MonitorApplyTemplatesInputSchema extends Named<
  typeof monitorApplyTemplatesInputSchemaDefinition
> {}
export const monitorApplyTemplatesInputSchema: MonitorApplyTemplatesInputSchema =
  monitorApplyTemplatesInputSchemaDefinition;
export type MonitorApplyTemplatesInput = z.infer<typeof monitorApplyTemplatesInputSchema> & {
  /** The member turning them on, recorded as creator. */
  actorId?: string | null;
};

const monitorAppliedTemplatesSchemaDefinition = z
  .object({
    created: z.array(
      z
        .object({
          templateId: z.string(),
          monitorId: z.string(),
          evaluatorId: z.string(),
          name: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export interface MonitorAppliedTemplatesSchema extends Named<
  typeof monitorAppliedTemplatesSchemaDefinition
> {}
export const monitorAppliedTemplatesSchema: MonitorAppliedTemplatesSchema =
  monitorAppliedTemplatesSchemaDefinition;
export type MonitorAppliedTemplates = z.infer<typeof monitorAppliedTemplatesSchema>;

const monitorTemplateSpanNamesSchemaDefinition = z
  .object({ names: z.array(z.object({ name: z.string(), count: z.number() }).strict()) })
  .strict();
export interface MonitorTemplateSpanNamesSchema extends Named<
  typeof monitorTemplateSpanNamesSchemaDefinition
> {}
export const monitorTemplateSpanNamesSchema: MonitorTemplateSpanNamesSchema =
  monitorTemplateSpanNamesSchemaDefinition;
export type MonitorTemplateSpanNames = z.infer<typeof monitorTemplateSpanNamesSchema>;

/** What a ticked template that names a span turns on with: the one name seen, else the editor. */
export function templateSpanPickOf(
  names: readonly Readonly<{ name: string }>[],
): Readonly<{ kind: "fill"; span: string }> | Readonly<{ kind: "open_editor" }> {
  const [only, ...rest] = names;
  return only && rest.length === 0 ? { kind: "fill", span: only.name } : { kind: "open_editor" };
}

/** The model a judge saved without one runs on; a new judge takes the project's own default. */
export const DEFAULT_LLM_JUDGE_MODEL = "openai/gpt-6-luna";

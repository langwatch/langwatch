import type { Named } from "@langwatch/module";
import { z } from "zod";

import { automationFilterValueSchema, automationFiltersSchema } from "./automation-filters.ts";
import { MAX_TRACE_DEBOUNCE_MS, MIN_TRACE_DEBOUNCE_MS } from "./cadences.ts";
import { graphAlertActionParamsSchema } from "./graph-alert.ts";
import { datasetSampleRateSchema } from "./providers/dataset.ts";
import { labelActionParamsSchema } from "./providers/label.ts";
import { DEFAULT_WEBHOOK_CONTENT_TYPE } from "./providers/webhook.ts";
import { reportActionParamsSchema } from "./report.ts";
import { TRIGGER_MATCH_PREVIEW_LIMIT, triggerFireRowSchema } from "./trigger.queries.ts";
import {
  alertTypeSchema,
  notificationCadenceSchema,
  triggerActionSchema,
  triggerTemplateDraftSchema,
} from "./trigger.ts";
import { valueAlertRuleWireSchema } from "./value-alert.ts";

/**
 * Transport input schemas for the automation authoring and activity surfaces; separate
 * from `trigger.commands.ts` command shapes that describe what AutomationService accepts.
 */

/** The project an automation call is about, and the whole input of five reads. */
const automationApiProjectScopeSchemaDefinition = z.object({ projectId: z.string() });
export interface AutomationApiProjectScopeSchema extends Named<
  typeof automationApiProjectScopeSchemaDefinition
> {}
export const automationApiProjectScopeSchema: AutomationApiProjectScopeSchema =
  automationApiProjectScopeSchemaDefinition;
export type AutomationApiProjectScope = z.infer<typeof automationApiProjectScopeSchema>;

/** One automation in one project. */
const automationApiTriggerScopeSchemaDefinition = z.object({
  projectId: z.string(),
  triggerId: z.string(),
});
export interface AutomationApiTriggerScopeSchema extends Named<
  typeof automationApiTriggerScopeSchemaDefinition
> {}
export const automationApiTriggerScopeSchema: AutomationApiTriggerScopeSchema =
  automationApiTriggerScopeSchemaDefinition;
export type AutomationApiTriggerScope = z.infer<typeof automationApiTriggerScopeSchema>;

/**
 * Per-trigger trace-readiness debounce. Constrained on the wire so a hostile or
 * buggy client can't pin a trace in the settle stage indefinitely.
 */
export const automationApiTraceDebounceMsSchema = z
  .number()
  .int()
  .min(MIN_TRACE_DEBOUNCE_MS)
  .max(MAX_TRACE_DEBOUNCE_MS);

/** The automation a test fire is rendering the message for. */
const automationApiTriggerIdentitySchemaDefinition = z.object({
  name: z.string(),
  alertType: alertTypeSchema.nullable().default(null),
});
export interface AutomationApiTriggerIdentitySchema extends Named<
  typeof automationApiTriggerIdentitySchemaDefinition
> {}
export const automationApiTriggerIdentitySchema: AutomationApiTriggerIdentitySchema =
  automationApiTriggerIdentitySchemaDefinition;
export type AutomationApiTriggerIdentity = z.infer<typeof automationApiTriggerIdentitySchema>;

/** Validates filter value structure without restricting field names. */
const automationApiPermissiveFiltersSchemaDefinition = z.record(
  z.string(),
  automationFilterValueSchema,
);
export interface AutomationApiPermissiveFiltersSchema extends Named<
  typeof automationApiPermissiveFiltersSchemaDefinition
> {}
export const automationApiPermissiveFiltersSchema: AutomationApiPermissiveFiltersSchema =
  automationApiPermissiveFiltersSchemaDefinition;

const automationApiActionParamsSchemaDefinition = z.object({
  // createdByUserId is server-stamped from the session — the wire MUST NOT
  // carry it or a hostile client can forge audit attribution
  // (builder5015-002 / applyr-002).
  members: z.string().array().optional(),
  // The named connection a Slack automation delivers through (ARCHITECTURE.md §3).
  // When set, the legacy secret fields below are ignored and never stored.
  slackIntegrationId: z.string().optional(),
  slackWebhook: z.string().optional(),
  // ADR-041 Slack bot delivery. `slackBotToken` arrives as plaintext (or the
  // "kept" sentinel / blank on edit) and is encrypted server-side before
  // persist; it is never returned to the client. `slackBotTokenSet` is a
  // read-only echo the client ignores on the way in.
  slackDelivery: z.enum(["webhook", "bot"]).optional(),
  slackBotToken: z.string().optional(),
  slackChannelId: z.string().optional(),
  slackBotTokenSet: z.boolean().optional(),
  datasetId: z.string().optional(),
  datasetMapping: z
    .object({ mapping: z.unknown().optional(), expansions: z.array(z.string()).optional() })
    .optional(),
  sampleRate: datasetSampleRateSchema.optional(),
  annotators: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  // ADR-040 SEND_WEBHOOK destination — the per-action provider schema
  // re-validates the shape (https-only URL, sanitized headers) below.
  url: z.string().optional(),
  method: z.enum(["POST", "PUT", "PATCH"]).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  bodyTemplate: z.string().nullable().optional(),
  contentType: z.string().optional(),
  // ADD_LABEL: the label provider's own fields, without its default so no other action gets one.
  label: labelActionParamsSchema.shape.label.optional(),
  removeOnPass: labelActionParamsSchema.shape.removeOnPass.unwrap().optional(),
});
export interface AutomationApiActionParamsSchema extends Named<
  typeof automationApiActionParamsSchemaDefinition
> {}
export const automationApiActionParamsSchema: AutomationApiActionParamsSchema =
  automationApiActionParamsSchemaDefinition;
export type AutomationApiActionParams = z.infer<typeof automationApiActionParamsSchema>;

/**
 * The legacy create path. Narrower than `automationApiActionParamsSchema` on
 * purpose: it carries no webhook destination and no Slack bot connection,
 * which is why the router refuses `SEND_WEBHOOK` here outright.
 */
const automationApiCreateInputSchemaDefinition = z.object({
  projectId: z.string(),
  name: z.string(),
  action: triggerActionSchema,
  filters: automationFiltersSchema,
  notificationCadence: notificationCadenceSchema.optional(),
  actionParams: z.object({
    // createdByUserId is server-stamped — do not accept from wire
    // (builder5015-002 / applyr-002).
    members: z.string().array().optional(),
    slackIntegrationId: z.string().optional(),
    slackChannelId: z.string().optional(),
    slackWebhook: z.string().optional(),
    datasetId: z.string().optional(),
    datasetMapping: z
      .object({
        mapping: z.unknown().optional(),
        expansions: z.array(z.string()).optional(),
      })
      .optional(),
    annotators: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
        }),
      )
      .optional(),
  }),
});
export interface AutomationApiCreateInputSchema extends Named<
  typeof automationApiCreateInputSchemaDefinition
> {}
export const automationApiCreateInputSchema: AutomationApiCreateInputSchema =
  automationApiCreateInputSchemaDefinition;
export type AutomationApiCreateInput = z.infer<typeof automationApiCreateInputSchema>;

const automationApiRecentFiresInputSchemaDefinition = z.object({
  projectId: z.string(),
  triggerId: z.string(),
  limit: z.number().int().min(1).max(20).default(20),
});
export interface AutomationApiRecentFiresInputSchema extends Named<
  typeof automationApiRecentFiresInputSchemaDefinition
> {}
export const automationApiRecentFiresInputSchema: AutomationApiRecentFiresInputSchema =
  automationApiRecentFiresInputSchemaDefinition;
export type AutomationApiRecentFiresInput = z.infer<typeof automationApiRecentFiresInputSchema>;

const automationApiWebhookDeliveriesInputSchemaDefinition = z.object({
  projectId: z.string(),
  triggerId: z.string(),
  limit: z.number().int().min(1).max(50).default(50),
});
export interface AutomationApiWebhookDeliveriesInputSchema extends Named<
  typeof automationApiWebhookDeliveriesInputSchemaDefinition
> {}
export const automationApiWebhookDeliveriesInputSchema: AutomationApiWebhookDeliveriesInputSchema =
  automationApiWebhookDeliveriesInputSchemaDefinition;
export type AutomationApiWebhookDeliveriesInput = z.infer<
  typeof automationApiWebhookDeliveriesInputSchema
>;

const automationApiRecentActivityInputSchemaDefinition = z.object({
  projectId: z.string(),
  limit: z.number().int().min(1).max(200).default(100),
});
export interface AutomationApiRecentActivityInputSchema extends Named<
  typeof automationApiRecentActivityInputSchemaDefinition
> {}
export const automationApiRecentActivityInputSchema: AutomationApiRecentActivityInputSchema =
  automationApiRecentActivityInputSchemaDefinition;
export type AutomationApiRecentActivityInput = z.infer<
  typeof automationApiRecentActivityInputSchema
>;

const automationApiToggleTriggerInputSchemaDefinition = z.object({
  triggerId: z.string(),
  active: z.boolean(),
  projectId: z.string(),
});
export interface AutomationApiToggleTriggerInputSchema extends Named<
  typeof automationApiToggleTriggerInputSchemaDefinition
> {}
export const automationApiToggleTriggerInputSchema: AutomationApiToggleTriggerInputSchema =
  automationApiToggleTriggerInputSchemaDefinition;
export type AutomationApiToggleTriggerInput = z.infer<typeof automationApiToggleTriggerInputSchema>;

/** Suspension (ADR-209): the projects of the organizations only the suspended person belongs to. */
const automationApiDeactivateProjectTriggersInputSchemaDefinition = z
  .object({ projectIds: z.array(z.string().min(1)).readonly() })
  .strict();
export interface AutomationApiDeactivateProjectTriggersInputSchema extends Named<
  typeof automationApiDeactivateProjectTriggersInputSchemaDefinition
> {}
export const automationApiDeactivateProjectTriggersInputSchema: AutomationApiDeactivateProjectTriggersInputSchema =
  automationApiDeactivateProjectTriggersInputSchemaDefinition;
export type AutomationApiDeactivateProjectTriggersInput = z.infer<
  typeof automationApiDeactivateProjectTriggersInputSchema
>;

/** The channels a connection's bot can see; a webhook connection lists nothing (`no_token`). */
const automationApiListSlackChannelsInputSchemaDefinition = z.object({
  projectId: z.string(),
  slackIntegrationId: z.string(),
});
export interface AutomationApiListSlackChannelsInputSchema extends Named<
  typeof automationApiListSlackChannelsInputSchemaDefinition
> {}
export const automationApiListSlackChannelsInputSchema: AutomationApiListSlackChannelsInputSchema =
  automationApiListSlackChannelsInputSchemaDefinition;
export type AutomationApiListSlackChannelsInput = z.infer<
  typeof automationApiListSlackChannelsInputSchema
>;

const automationApiUpdateTriggerFiltersInputSchemaDefinition = z.object({
  triggerId: z.string(),
  projectId: z.string(),
  filters: automationApiPermissiveFiltersSchema,
});
export interface AutomationApiUpdateTriggerFiltersInputSchema extends Named<
  typeof automationApiUpdateTriggerFiltersInputSchemaDefinition
> {}
export const automationApiUpdateTriggerFiltersInputSchema: AutomationApiUpdateTriggerFiltersInputSchema =
  automationApiUpdateTriggerFiltersInputSchemaDefinition;
export type AutomationApiUpdateTriggerFiltersInput = z.infer<
  typeof automationApiUpdateTriggerFiltersInputSchema
>;

const automationApiTestFireInputSchemaDefinition = z.object({
  projectId: z.string(),
  channel: z.enum(["email", "slack", "webhook"]),
  trigger: automationApiTriggerIdentitySchema,
  draft: triggerTemplateDraftSchema,
  webhook: z.string().url().startsWith("https://hooks.slack.com/").nullable().default(null),
  /** ADR-040 generic HTTP test fire: the full request shape, body
   *  template included (it lives in actionParams, not the four Trigger
   *  template columns). URL shape is re-validated by the provider
   *  schema; the real SSRF gate runs inside the sender. */
  webhookDestination: z
    .object({
      url: z.string().url(),
      method: z.enum(["POST", "PUT", "PATCH"]).default("POST"),
      headers: z.record(z.string(), z.string()).default({}),
      bodyTemplate: z.string().nullable().default(null),
      /** Stripped of CR/LF so a typed value cannot smuggle a second header; stripping can
       *  empty it, and an empty value would ship a blank header, so that reads as JSON. */
      contentType: z
        .string()
        .default(DEFAULT_WEBHOOK_CONTENT_TYPE)
        .transform(
          (value) => value.replace(/[\r\n\0]+/g, " ").trim() || DEFAULT_WEBHOOK_CONTENT_TYPE,
        ),
    })
    .nullable()
    .default(null),
  /** Set when the Slack automation uses a bot connection. `botToken` is
   *  the freshly-typed token (fresh draft); null means "use the saved
   *  automation's stored token", resolved server-side via `automationId`. */
  botDestination: z
    .object({
      channelId: z.string(),
      botToken: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  /** The saved automation being edited, so a kept (un-retyped) bot token
   *  can be loaded + decrypted for the test fire. */
  automationId: z.string().optional(),
  /** The draft's Slack connection. Wins over `webhook` and
   *  `botDestination.botToken`; a bot connection still needs
   *  `botDestination.channelId`. */
  slackIntegrationId: z.string().optional(),
  // Present when the draft is a custom-graph alert: the test message
  // then renders the alert-shaped example context + alert defaults,
  // matching what a real fire sends. Detail fields only shape the
  // example copy — they are not persisted.
  graphAlert: z
    .object({
      graphName: z.string().max(200).optional(),
      metricLabel: z.string().max(200).optional(),
      operator: z.string().max(10).optional(),
      threshold: z.number().optional(),
      timePeriodMinutes: z.number().int().positive().optional(),
      periodLabel: z.string().max(100).optional(),
    })
    .nullable()
    .default(null),
  // Present when the draft is a scheduled report: the test message then
  // renders the report example context + report defaults, the same pair a
  // scheduled fire sends. `sourceKind` picks the example data, matching
  // the drawer's own preview.
  report: z
    .object({
      sourceKind: z.enum(["traceQuery", "customGraph", "dashboard"]),
      scheduleLabel: z.string().optional(),
    })
    .nullable()
    .default(null),
});
export interface AutomationApiTestFireInputSchema extends Named<
  typeof automationApiTestFireInputSchemaDefinition
> {}
export const automationApiTestFireInputSchema: AutomationApiTestFireInputSchema =
  automationApiTestFireInputSchemaDefinition;
export type AutomationApiTestFireInput = z.infer<typeof automationApiTestFireInputSchema>;

/** The email the drawer previews with example data, with no delivery. */
const automationApiPreviewEmailInputSchemaDefinition = automationApiTestFireInputSchema.pick({
  projectId: true,
  trigger: true,
  draft: true,
  graphAlert: true,
  report: true,
});
export interface AutomationApiPreviewEmailInputSchema extends Named<
  typeof automationApiPreviewEmailInputSchemaDefinition
> {}
export const automationApiPreviewEmailInputSchema: AutomationApiPreviewEmailInputSchema =
  automationApiPreviewEmailInputSchemaDefinition;
export type AutomationApiPreviewEmailInput = z.infer<typeof automationApiPreviewEmailInputSchema>;

/** Characters of one text of a match an email preview is built from. */
const PREVIEW_MATCH_TEXT_MAX = 2_000;

/** The email built from the matches given, or from the example data without them. */
const automationApiPreviewMatchedEmailInputSchemaDefinition = z.object({
  ...automationApiPreviewEmailInputSchemaDefinition.shape,
  /** The automation's configured message, which a delivery puts after the matches. */
  message: z.string().nullable().optional(),
  matches: z
    .array(
      z.object({
        traceId: z.string().max(500),
        input: z.string().max(PREVIEW_MATCH_TEXT_MAX),
        output: z.string().max(PREVIEW_MATCH_TEXT_MAX),
      }),
    )
    .min(1)
    .max(TRIGGER_MATCH_PREVIEW_LIMIT)
    .optional(),
});
export interface AutomationApiPreviewMatchedEmailInputSchema extends Named<
  typeof automationApiPreviewMatchedEmailInputSchemaDefinition
> {}
export const automationApiPreviewMatchedEmailInputSchema: AutomationApiPreviewMatchedEmailInputSchema =
  automationApiPreviewMatchedEmailInputSchemaDefinition;
export type AutomationApiPreviewMatchedEmailInput = z.infer<
  typeof automationApiPreviewMatchedEmailInputSchema
>;

const automationEmailPreviewSchemaDefinition = z.object({
  subject: z.string(),
  html: z.string(),
  usedDefault: z.boolean(),
  missingVariables: z.array(z.string()),
  errors: z.array(z.string()),
});
export interface AutomationEmailPreviewSchema extends Named<
  typeof automationEmailPreviewSchemaDefinition
> {}
export const automationEmailPreviewSchema: AutomationEmailPreviewSchema =
  automationEmailPreviewSchemaDefinition;
export type AutomationEmailPreview = z.infer<typeof automationEmailPreviewSchema>;

const automationApiUpsertInputSchemaDefinition = z.object({
  projectId: z.string(),
  triggerId: z.string().optional(),
  name: z.string().min(1),
  action: triggerActionSchema,
  alertType: alertTypeSchema.nullable().optional(),
  filters: automationFiltersSchema,
  /** ADR-043 Subject facet: the Traces-V2 liqe query the automation is
   *  about. When set, it supersedes `filters` (persisted as `{}`) and the
   *  dispatcher evaluates it in-memory. Trace-subject automations, plus
   *  trace-query REPORTS — where it scopes the traces the report sends. */
  filterQuery: z.string().nullable().optional(),
  customGraphId: z.string().nullable().optional(),
  /** Graph-threshold-alert rule. Present iff this is a graph alert
   *  (`customGraphId` set); merged into `actionParams` before persist
   *  so the dispatcher (cron + event-sourced) reads one shape. */
  graphAlert: graphAlertActionParamsSchema.optional(),
  /** Scheduled-report shape (source + schedule). Present iff this is a
   *  REPORT; mutually exclusive with graphAlert. */
  report: reportActionParamsSchema.optional(),
  actionParams: automationApiActionParamsSchema,
  templates: triggerTemplateDraftSchema,
  notificationCadence: notificationCadenceSchema.optional(),
  traceDebounceMs: automationApiTraceDebounceMsSchema.optional(),
  /** A LangWatchQL condition (trigger-query.feature): when set, the whole condition. */
  query: z.string().nullable().optional(),
  /** The online evaluation this automation follows up on; only beside a query naming it. */
  monitorId: z.string().nullable().optional(),
  /** The rule a value query fires by, merged into actionParams; only beside a value query. */
  valueAlert: valueAlertRuleWireSchema.optional(),
});
export interface AutomationApiUpsertInputSchema extends Named<
  typeof automationApiUpsertInputSchemaDefinition
> {}
export const automationApiUpsertInputSchema: AutomationApiUpsertInputSchema =
  automationApiUpsertInputSchemaDefinition;
export type AutomationApiUpsertInput = z.infer<typeof automationApiUpsertInputSchema>;

/** Where a fire-history page resumes: the `(createdAt, id)` of the last fire of the page before. */
const triggerFireCursorSchemaDefinition = z.object({ createdAt: z.date(), id: z.string().min(1) });
export interface TriggerFireCursorSchema extends Named<typeof triggerFireCursorSchemaDefinition> {}
export const triggerFireCursorSchema: TriggerFireCursorSchema = triggerFireCursorSchemaDefinition;
export type TriggerFireCursor = z.infer<typeof triggerFireCursorSchema>;

/** One page of a trigger's fires, newest first. Metadata only: no trace ids, no trace content. */
const triggerFirePageSchemaDefinition = z.object({
  fires: z.array(triggerFireRowSchema),
  nextCursor: triggerFireCursorSchema.nullable(),
});
export interface TriggerFirePageSchema extends Named<typeof triggerFirePageSchemaDefinition> {}
export const triggerFirePageSchema: TriggerFirePageSchema = triggerFirePageSchemaDefinition;
export type TriggerFirePage = z.infer<typeof triggerFirePageSchema>;

/** One page of one automation's fires, resuming after `cursor` when one is given. */
const automationApiFireHistoryInputSchemaDefinition = z.object({
  projectId: z.string(),
  triggerId: z.string(),
  limit: z.number().int().min(1).max(100),
  cursor: triggerFireCursorSchema.nullable(),
});
export interface AutomationApiFireHistoryInputSchema extends Named<
  typeof automationApiFireHistoryInputSchemaDefinition
> {}
export const automationApiFireHistoryInputSchema: AutomationApiFireHistoryInputSchema =
  automationApiFireHistoryInputSchemaDefinition;
export type AutomationApiFireHistoryInput = z.infer<typeof automationApiFireHistoryInputSchema>;

/** The view's page of fires: main's tRPC bounds (at most 50, 20 by default), cursor optional. */
const automationApiFireHistoryTrpcInputSchemaDefinition = z.object({
  projectId: z.string(),
  triggerId: z.string(),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.object({ createdAt: z.coerce.date(), id: z.string().min(1) }).nullish(),
});
export interface AutomationApiFireHistoryTrpcInputSchema extends Named<
  typeof automationApiFireHistoryTrpcInputSchemaDefinition
> {}
export const automationApiFireHistoryTrpcInputSchema: AutomationApiFireHistoryTrpcInputSchema =
  automationApiFireHistoryTrpcInputSchemaDefinition;

/**
 * What an alert's latest check observed and decided; metadata only, no trace ids.
 * Verdict and skip code read as plain strings, so a value a newer writer stored
 * survives the read and the view degrades it to a plain "checked".
 */
const triggerLatestEvaluationSchemaDefinition = z.object({
  triggerId: z.string(),
  projectId: z.string(),
  evaluatedAt: z.date(),
  verdict: z.string(),
  observedValue: z.number().nullable(),
  threshold: z.number().nullable(),
  operator: z.string().nullable(),
  timePeriodMinutes: z.number().int().nullable(),
  skipCode: z.string().nullable(),
});
export interface TriggerLatestEvaluationSchema extends Named<
  typeof triggerLatestEvaluationSchemaDefinition
> {}
export const triggerLatestEvaluationSchema: TriggerLatestEvaluationSchema =
  triggerLatestEvaluationSchemaDefinition;
export type TriggerLatestEvaluation = z.infer<typeof triggerLatestEvaluationSchema>;

/** When an automation acts next: one answer per kind, paused answered first for all. */
const nextFiringSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("paused"),
    subject: z.enum(["schedule", "alert", "automation"]),
    /** Set when the platform paused it, null when a person switched it off. */
    pausedReason: z.string().nullable(),
    /** When it stopped acting, for a platform pause; null when a person switched it off. */
    pausedAt: z.date().nullable(),
  }),
  z.object({ kind: z.literal("schedule"), nextRunAt: z.date().nullable() }),
  z.object({
    kind: z.literal("digest"),
    cadence: notificationCadenceSchema,
    windowClosesAt: z.date(),
  }),
  z.object({ kind: z.literal("immediate"), traceDebounceMs: z.number() }),
  z.object({ kind: z.literal("alert"), sweepIntervalMs: z.number() }),
  /** A value alert: its query is checked on a cadence set by its window. */
  z.object({ kind: z.literal("value"), checkIntervalMs: z.number() }),
  /** A batch alert: checked once each time a batch of its online evaluation settles. */
  z.object({ kind: z.literal("batch") }),
]);
export interface NextFiringSchema extends Named<typeof nextFiringSchemaDefinition> {}
export const nextFiringSchema: NextFiringSchema = nextFiringSchemaDefinition;
export type NextFiring = z.infer<typeof nextFiringSchema>;

const automationApiPreviewQueryMatchesInputSchemaDefinition = z.object({
  projectId: z.string(),
  query: z.string(),
});
export interface AutomationApiPreviewQueryMatchesInputSchema extends Named<
  typeof automationApiPreviewQueryMatchesInputSchemaDefinition
> {}
export const automationApiPreviewQueryMatchesInputSchema: AutomationApiPreviewQueryMatchesInputSchema =
  automationApiPreviewQueryMatchesInputSchemaDefinition;
export type AutomationApiPreviewQueryMatchesInput = z.infer<
  typeof automationApiPreviewQueryMatchesInputSchema
>;

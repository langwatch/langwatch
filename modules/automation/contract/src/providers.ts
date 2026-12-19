import type * as providerTypesModule from "./provider-types.ts";
/** Shared provider vocabulary used by the automation contract and adapters. */
import { annotationQueueActionParamsSchema } from "./providers/annotation-queue.ts";
import { askLangyActionParamsSchema } from "./providers/ask-langy.ts";
import { datasetActionParamsSchema } from "./providers/dataset.ts";
import { emailActionParamsSchema } from "./providers/email.ts";
import { labelActionParamsSchema } from "./providers/label.ts";
import { slackActionParamsSchema } from "./providers/slack.ts";
import { webhookActionParamsSchema } from "./providers/webhook.ts";
import type * as triggerModule from "./trigger.ts";

export type {
  Category,
  PreviewEnvelope,
  SavedTriggerRow,
  SharedDef,
  SlackTemplateTypeColumn,
  TemplateDraft,
} from "./provider-types.ts";
export type AlertType = triggerModule.AlertType;
export type TriggerAction = triggerModule.TriggerAction;
export {
  ASK_LANGY_DEFAULT_CADENCE,
  ASK_LANGY_INVESTIGATION_CHARGE_USD,
  ASK_LANGY_MAX_PER_DAY_DEFAULT,
  ASK_LANGY_MAX_PER_DAY_MAX,
  ASK_LANGY_MAX_PER_DAY_MIN,
  ASK_LANGY_MAX_TRACE_IDS,
  ASK_LANGY_PROJECT_MAX_PER_DAY,
  ASK_LANGY_STOP_AFTER_IGNORED_DEFAULT,
  ASK_LANGY_STOP_AFTER_IGNORED_MAX,
  ASK_LANGY_STOP_AFTER_IGNORED_MIN,
  askLangyActionParamsSchema,
  type AskLangyActionParams,
  type AskLangyActionParamsSchema,
} from "./providers/ask-langy.ts";
export {
  annotationQueueActionParamsSchema,
  type AnnotationQueueActionParams,
  type AnnotationQueueActionParamsSchema,
} from "./providers/annotation-queue.ts";
export {
  datasetActionParamsSchema,
  datasetMappingSchema,
  datasetSampleRateSchema,
  traceMappingEntrySchema,
  type DatasetActionParams,
  type DatasetMappingSchema,
  type TraceMappingEntrySchema,
  type DatasetActionParamsSchema,
} from "./providers/dataset.ts";
export {
  EMAIL_RX,
  emailActionParamsSchema,
  type EmailActionParams,
  type EmailPreview,
  type EmailActionParamsSchema,
} from "./providers/email.ts";
export {
  AUTOMATION_LABEL_MAX_LENGTH,
  labelActionParamsSchema,
  type LabelActionParams,
  type LabelActionParamsSchema,
} from "./providers/label.ts";
export {
  SLACK_BOT_TOKEN_KEPT,
  SLACK_DELIVERY_METHODS,
  SLACK_TEMPLATE_TYPES,
  isSlackWebhookUrl,
  slackActionParamsSchema,
  slackDeliveryMethodOf,
  slackDeliveryMethodSchema,
  slackTemplateTypeSchema,
  type SlackActionParams,
  type SlackDeliveryMethod,
  type SlackPreview,
  type SlackPreviewPayload,
  type SlackTemplateType,
  type SlackActionParamsSchema,
} from "./providers/slack.ts";
export {
  DEFAULT_WEBHOOK_CONTENT_TYPE,
  isJsonWebhookContentType,
  isWebhookContentType,
  webhookActionParamsSchema,
  webhookUrlSchema,
  type WebhookActionParams,
  type WebhookPreview,
  type WebhookActionParamsSchema,
} from "./providers/webhook.ts";

export const providerActionValues = [
  "SEND_EMAIL",
  "ADD_TO_DATASET",
  "ADD_TO_ANNOTATION_QUEUE",
  "SEND_SLACK_MESSAGE",
  "SEND_WEBHOOK",
  "ADD_LABEL",
  "ASK_LANGY",
] as const;

/**
 * Runtime enum-shaped values for browser/client callers. The corresponding types are exported by
 * `trigger.ts` and remain string-literal unions.
 */
export const TriggerAction = {
  SEND_EMAIL: "SEND_EMAIL",
  ADD_TO_DATASET: "ADD_TO_DATASET",
  ADD_TO_ANNOTATION_QUEUE: "ADD_TO_ANNOTATION_QUEUE",
  SEND_SLACK_MESSAGE: "SEND_SLACK_MESSAGE",
  SEND_WEBHOOK: "SEND_WEBHOOK",
  ADD_LABEL: "ADD_LABEL",
  ASK_LANGY: "ASK_LANGY",
} as const;

export const AlertType = {
  CRITICAL: "CRITICAL",
  WARNING: "WARNING",
  INFO: "INFO",
} as const;

/**
 * Shared provider registry entries. They remain contract data so web and server adapters pair the
 * same action metadata and Zod validation.
 */
export const annotationQueueProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.ADD_TO_ANNOTATION_QUEUE,
  category: "action",
  label: "Add to annotation queue",
  description: "Queue matched traces for a human to label.",
  actionParamsSchema: annotationQueueActionParamsSchema,
};
export const datasetProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.ADD_TO_DATASET,
  category: "action",
  label: "Add to dataset",
  description: "Append matched traces to a dataset for later evaluation.",
  actionParamsSchema: datasetActionParamsSchema,
};
export const labelProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.ADD_LABEL,
  category: "action",
  label: "Add a label",
  description: "Label matched traces so you can filter them in the traces view.",
  actionParamsSchema: labelActionParamsSchema,
};
export const emailProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.SEND_EMAIL,
  category: "notify",
  label: "Email",
  description: "Send an email to one or more team members or external recipients.",
  actionParamsSchema: emailActionParamsSchema,
};
export const slackProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.SEND_SLACK_MESSAGE,
  category: "notify",
  label: "Slack",
  description: "Post a message to Slack when a trace matches.",
  alertDescription: "Post a message to Slack when it fires.",
  reportDescription: "Post the report to Slack on its schedule.",
  actionParamsSchema: slackActionParamsSchema,
};
export const webhookProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.SEND_WEBHOOK,
  category: "notify",
  label: "Webhook",
  description: "Send a request with a body you shape to your own endpoint when a trace matches.",
  alertDescription: "Send a request with a body you shape to your own endpoint when it fires.",
  actionParamsSchema: webhookActionParamsSchema,
};
export const askLangyProvider: providerTypesModule.SharedDef = {
  action: TriggerAction.ASK_LANGY,
  category: "notify",
  label: "Ask Langy to investigate",
  description:
    "Langy reads each batch of failing results and posts what it found to your Agent Feed.",
  alertDescription:
    "Langy reads the results behind the alert and posts what it found to your Agent Feed.",
  actionParamsSchema: askLangyActionParamsSchema,
};

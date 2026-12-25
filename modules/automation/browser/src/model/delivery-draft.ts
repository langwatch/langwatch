/**
 * Where a statement trigger sends what it finds, as the statement editor and the follow-up
 * actions block hold it: an email list, a Slack connection (and a channel for a bot), a webhook
 * URL or a dataset. Pure: params to save, the test fire's input, a summary and what is missing.
 */
import {
  batchAlertMetricLabel,
  batchAlertShownValues,
  isBatchAlertRule,
  type AutomationApiActionParams,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import { findWebhookUrlProblem, webhookMethodSchema } from "@langwatch/webhook-contract";
import { z } from "zod";

/** Stored settings the controls do not draw (a webhook's method, headers, body), saved as read. */
type KeptParams = Readonly<{ kept?: Readonly<Record<string, unknown>> | undefined }>;

export type DeliveryDraft =
  | Readonly<{ action: "SEND_EMAIL"; members: readonly string[] }>
  | Readonly<{ action: "SEND_SLACK_MESSAGE"; slackIntegrationId: string; slackChannelId: string }>
  | (KeptParams & Readonly<{ action: "SEND_WEBHOOK"; url: string }>)
  | (KeptParams & Readonly<{ action: "ADD_TO_DATASET"; datasetId: string }>);

export type DeliveryAction = DeliveryDraft["action"];

/** A Slack connection as a picker names it; a bot also needs a channel. */
export type SlackDestination = Readonly<{ id: string; name: string; kind: string }>;

export type NamedRef = Readonly<{ id: string; name: string }>;

const NOTIFY_ACTIONS: readonly string[] = ["SEND_EMAIL", "SEND_SLACK_MESSAGE", "SEND_WEBHOOK"];

/** Whether the action sends a message, rather than writing rows somewhere. */
export function isNotifyAction(action: string): boolean {
  return NOTIFY_ACTIONS.includes(action);
}

/** A new alert's destination: email to the reader, when their address is known. */
export function defaultAlertDelivery(email: string | null | undefined): DeliveryDraft {
  return { action: "SEND_EMAIL", members: email ? [email] : [] };
}

/** A new alert's destination where the installation may have no mail provider: a webhook then. */
export function defaultDeliveryFor({
  email,
  canEmail,
}: {
  email: string | null | undefined;
  canEmail: boolean;
}): DeliveryDraft {
  return canEmail ? defaultAlertDelivery(email) : { action: "SEND_WEBHOOK", url: "" };
}

/** The params a save sends for the draft. */
export function actionParamsOf(draft: DeliveryDraft): AutomationApiActionParams {
  switch (draft.action) {
    case "SEND_EMAIL":
      return { members: [...draft.members] };
    case "SEND_SLACK_MESSAGE":
      return {
        slackIntegrationId: draft.slackIntegrationId,
        ...(draft.slackChannelId ? { slackChannelId: draft.slackChannelId } : {}),
      };
    case "SEND_WEBHOOK":
      return { method: "POST", ...draft.kept, url: draft.url };
    case "ADD_TO_DATASET":
      return { ...draft.kept, datasetId: draft.datasetId };
  }
}

/** The stored params besides the drawn one; a webhook's POST is the default a save writes. */
function keptBesides({
  params,
  drawn,
}: {
  params: Readonly<Record<string, unknown>>;
  drawn: string;
}): Readonly<Record<string, unknown>> | undefined {
  const kept = Object.fromEntries(
    Object.entries(params).filter(
      ([key, value]) => key !== drawn && !(key === "method" && value === "POST"),
    ),
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The draft a stored trigger holds, or undefined for an action this editor does not write. */
export function parseDeliveryDraft(trigger: {
  action: string;
  actionParams: Readonly<Record<string, unknown>>;
}): DeliveryDraft | undefined {
  const params = trigger.actionParams;
  switch (trigger.action) {
    case "SEND_EMAIL":
      return {
        action: "SEND_EMAIL",
        members: Array.isArray(params.members)
          ? params.members.filter((m) => typeof m === "string")
          : [],
      };
    case "SEND_SLACK_MESSAGE":
      return {
        action: "SEND_SLACK_MESSAGE",
        slackIntegrationId: stringOf(params.slackIntegrationId),
        slackChannelId: stringOf(params.slackChannelId),
      };
    case "SEND_WEBHOOK":
      return {
        action: "SEND_WEBHOOK",
        url: stringOf(params.url),
        kept: keptBesides({ params, drawn: "url" }),
      };
    case "ADD_TO_DATASET":
      return {
        action: "ADD_TO_DATASET",
        datasetId: stringOf(params.datasetId),
        kept: keptBesides({ params, drawn: "datasetId" }),
      };
    default:
      return undefined;
  }
}

/** Why the draft cannot be saved yet, or undefined when it can. */
export function deriveDeliveryIssue({
  draft,
  slackConnections,
  canEmail = true,
  allowsInsecureLocalUrls = false,
}: {
  draft: DeliveryDraft;
  slackConnections: readonly SlackDestination[];
  /** Whether the installation has a mail provider; without one email cannot be picked. */
  canEmail?: boolean;
  /** The server's dev switch: a webhook URL may then use http or a port. */
  allowsInsecureLocalUrls?: boolean;
}): string | undefined {
  switch (draft.action) {
    case "SEND_EMAIL":
      if (!canEmail) return "Email is not set up on this installation. Pick Slack or a webhook.";
      return draft.members.length === 0 ? "Add an email address." : undefined;
    case "SEND_SLACK_MESSAGE": {
      if (!draft.slackIntegrationId) return "Pick a Slack connection.";
      const connection = slackConnections.find((c) => c.id === draft.slackIntegrationId);
      return connection?.kind === "BOT" && !draft.slackChannelId
        ? "Add the Slack channel ID."
        : undefined;
    }
    case "SEND_WEBHOOK": {
      const url = draft.url.trim();
      if (url === "") return "Add an https webhook URL.";
      return (
        findWebhookUrlProblem(url, { allowInsecureOrigin: allowsInsecureLocalUrls })?.message ??
        undefined
      );
    }
    case "ADD_TO_DATASET":
      return draft.datasetId ? undefined : "Pick a dataset.";
  }
}

/** One short line saying where it goes: "#alerts", "me@acme.com", a URL or the dataset. */
export function deliverySummary({
  draft,
  slackConnections,
  datasets,
  datasetsLoaded = false,
}: {
  draft: DeliveryDraft;
  slackConnections: readonly SlackDestination[];
  datasets: readonly NamedRef[];
  /** Once the project's datasets have loaded, a named dataset missing from them was deleted. */
  datasetsLoaded?: boolean;
}): string {
  switch (draft.action) {
    case "SEND_EMAIL":
      return draft.members.join(", ") || "email";
    case "SEND_SLACK_MESSAGE": {
      const name = slackConnections.find((c) => c.id === draft.slackIntegrationId)?.name ?? "Slack";
      return draft.slackChannelId ? `${name} · ${draft.slackChannelId}` : name;
    }
    case "SEND_WEBHOOK":
      return draft.url || "webhook";
    case "ADD_TO_DATASET": {
      const name = datasets.find((d) => d.id === draft.datasetId)?.name;
      if (name) return name;
      return datasetsLoaded && draft.datasetId ? "a deleted dataset" : "a dataset";
    }
  }
}

const ACTION_WORDS: Readonly<Record<string, string>> = {
  SEND_EMAIL: "Email",
  SEND_SLACK_MESSAGE: "Slack message",
  SEND_WEBHOOK: "Webhook",
  ADD_TO_DATASET: "Add to dataset",
  ADD_TO_ANNOTATION_QUEUE: "Add to annotation queue",
  ADD_LABEL: "Add a label",
};

/** An action's short name, for a summary line. */
export function actionWords(action: string): string {
  return ACTION_WORDS[action] ?? action;
}

/** Email addresses typed as one line, split on commas and spaces. */
export function parseMembers(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** The kept settings beside a newly picked dataset: the old dataset's column mapping goes. */
export function keptOnDatasetChange({
  kept,
  from,
  to,
}: {
  kept: Readonly<Record<string, unknown>> | undefined;
  from: string;
  to: string;
}): Readonly<Record<string, unknown>> | undefined {
  if (!kept || from === to) return kept;
  const rest = Object.fromEntries(Object.entries(kept).filter(([key]) => key !== "datasetMapping"));
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/** A stored webhook's settings as a test fire repeats them; an unreadable one falls back. */
const keptWebhookSchema = z.object({
  method: webhookMethodSchema.catch("POST"),
  headers: z.record(z.string(), z.string()).catch({}),
  bodyTemplate: z.string().nullable().catch(null),
  contentType: z.string().catch("application/json"),
});

/** The method, headers and body a webhook draft keeps, as its requests are sent. */
export function webhookSettingsOf(draft: Extract<DeliveryDraft, { action: "SEND_WEBHOOK" }>) {
  return keptWebhookSchema.parse(draft.kept ?? {});
}

/** What a trigger without a name is called in a test or a preview. */
export const UNNAMED_AUTOMATION = "Your automation";

/** The example alert of a value rule: its threshold and window, or its batch. */
export function graphAlertOf({ name, rule }: { name: string; rule: ValueAlertRule }) {
  const { operator, threshold } = rule;
  const graphName = name || UNNAMED_AUTOMATION;
  if (isBatchAlertRule(rule)) {
    const { metric } = rule.batch;
    return {
      graphName,
      metricLabel: batchAlertMetricLabel({ metric }),
      operator,
      threshold: batchAlertShownValues({ metric, value: 0, threshold }).threshold,
      periodLabel: "latest batch",
    };
  }
  return {
    graphName,
    metricLabel: "Your query's value",
    operator,
    threshold,
    timePeriodMinutes: rule.timePeriod,
  };
}

/** What the test fire procedure takes for a notify draft; undefined for a dataset. */
export function buildTestFireInput({
  draft,
  projectId,
  name,
  automationId,
  rule,
}: {
  draft: DeliveryDraft;
  projectId: string;
  name: string;
  automationId?: string | undefined;
  /** A value statement's rule: its test is the alert it would send. */
  rule?: ValueAlertRule | undefined;
}) {
  const base = {
    projectId,
    trigger: { name: name || UNNAMED_AUTOMATION, alertType: null },
    draft: {},
    webhook: null,
    botDestination: null,
    webhookDestination: null,
    graphAlert: rule ? graphAlertOf({ name, rule }) : null,
    ...(automationId ? { automationId } : {}),
  };
  switch (draft.action) {
    case "SEND_EMAIL":
      return { ...base, channel: "email" as const };
    case "SEND_SLACK_MESSAGE":
      return {
        ...base,
        channel: "slack" as const,
        slackIntegrationId: draft.slackIntegrationId,
        botDestination: draft.slackChannelId
          ? { channelId: draft.slackChannelId, botToken: null }
          : null,
      };
    case "SEND_WEBHOOK":
      return {
        ...base,
        channel: "webhook" as const,
        webhookDestination: { ...webhookSettingsOf(draft), url: draft.url },
      };
    case "ADD_TO_DATASET":
      return undefined;
  }
}

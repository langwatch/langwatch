/**
 * Where a statement trigger sends what it finds, as the statement editor and the follow-up
 * actions block hold it: an email list, a Slack connection (and a channel for a bot), a webhook
 * URL or a dataset. Pure: params to save, the test fire's input, a summary and what is missing.
 */
import type { AutomationApiActionParams } from "@langwatch/automation-contract";

export type DeliveryDraft =
  | Readonly<{ action: "SEND_EMAIL"; members: readonly string[] }>
  | Readonly<{ action: "SEND_SLACK_MESSAGE"; slackIntegrationId: string; slackChannelId: string }>
  | Readonly<{ action: "SEND_WEBHOOK"; url: string }>
  | Readonly<{ action: "ADD_TO_DATASET"; datasetId: string }>;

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
      return { url: draft.url, method: "POST" };
    case "ADD_TO_DATASET":
      return { datasetId: draft.datasetId };
  }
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
      return { action: "SEND_WEBHOOK", url: stringOf(params.url) };
    case "ADD_TO_DATASET":
      return { action: "ADD_TO_DATASET", datasetId: stringOf(params.datasetId) };
    default:
      return undefined;
  }
}

/** Why the draft cannot be saved yet, or undefined when it can. */
export function deriveDeliveryIssue({
  draft,
  slackConnections,
}: {
  draft: DeliveryDraft;
  slackConnections: readonly SlackDestination[];
}): string | undefined {
  switch (draft.action) {
    case "SEND_EMAIL":
      return draft.members.length === 0 ? "Add an email address." : undefined;
    case "SEND_SLACK_MESSAGE": {
      if (!draft.slackIntegrationId) return "Pick a Slack connection.";
      const connection = slackConnections.find((c) => c.id === draft.slackIntegrationId);
      return connection?.kind === "BOT" && !draft.slackChannelId
        ? "Add the Slack channel ID."
        : undefined;
    }
    case "SEND_WEBHOOK":
      return draft.url.startsWith("https://") ? undefined : "Add an https webhook URL.";
    case "ADD_TO_DATASET":
      return draft.datasetId ? undefined : "Pick a dataset.";
  }
}

/** One short line saying where it goes: "#alerts", "me@acme.com", a URL or the dataset. */
export function deliverySummary({
  draft,
  slackConnections,
  datasets,
}: {
  draft: DeliveryDraft;
  slackConnections: readonly SlackDestination[];
  datasets: readonly NamedRef[];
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
    case "ADD_TO_DATASET":
      return datasets.find((d) => d.id === draft.datasetId)?.name ?? "a dataset";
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

/** What the test fire procedure takes for a notify draft; undefined for a dataset. */
export function buildTestFireInput({
  draft,
  projectId,
  name,
  automationId,
}: {
  draft: DeliveryDraft;
  projectId: string;
  name: string;
  automationId?: string | undefined;
}) {
  const base = {
    projectId,
    trigger: { name: name || "Your automation", alertType: null },
    draft: {},
    webhook: null,
    botDestination: null,
    webhookDestination: null,
    graphAlert: null,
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
        webhookDestination: {
          url: draft.url,
          method: "POST" as const,
          headers: {},
          bodyTemplate: null,
          contentType: "application/json",
        },
      };
    case "ADD_TO_DATASET":
      return undefined;
  }
}

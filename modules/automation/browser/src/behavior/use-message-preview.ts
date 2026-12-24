import {
  buildExampleGraphAlertTemplateContext,
  buildTemplateContext,
  defaultsForSourceKind,
  renderTriggerSlack,
  renderWebhookBody,
  resolveSlackTemplateType,
  type AutomationApiPreviewEmailInput,
  type TriggerTemplateDraft,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import type { WebhookMethod } from "@langwatch/webhook-contract";
import { useEffect, useState } from "react";

import { useAutomationHost } from "../model/automation-host.ts";
import {
  graphAlertOf,
  UNNAMED_AUTOMATION,
  webhookSettingsOf,
  type DeliveryDraft,
} from "../model/delivery-draft.ts";
import { slackPayloadText } from "../model/slack-payload-text.ts";
import type { MessageMatch } from "../model/trigger-match-preview.ts";
import { api } from "./automation-api.ts";

const RENDER_DELAY_MS = 300;

/** The message as rendered for its channel. */
export type RenderedMessage =
  | Readonly<{ channel: "email"; subject: string; html: string }>
  | Readonly<{ channel: "slack"; text: string }>
  | Readonly<{
      channel: "webhook";
      method: WebhookMethod;
      url: string;
      body: string;
      contentType: string;
    }>;

export type MessagePreviewState =
  | Readonly<{ kind: "none" | "loading" }>
  | Readonly<{ kind: "failed"; words: string; retry?: (() => void) | undefined }>
  | Readonly<{ kind: "ready"; message: RenderedMessage }>;

/** What a message preview is rendered from: the draft, and the matches or the value rule. */
export type MessageDraft = Readonly<{
  projectId: string;
  name: string;
  delivery: DeliveryDraft;
  templates: TriggerTemplateDraft | undefined;
  matches: readonly MessageMatch[];
  /** A value statement's rule: the message is then the alert. */
  rule: ValueAlertRule | undefined;
}>;

type RenderPlace = Readonly<{ baseHost: string; project: { name: string; slug: string } }>;

/** What a message must never be shown stale for: its matches, its channel, being an alert. */
function sourceKeyOf({ matches, delivery, rule }: MessageDraft): string {
  return JSON.stringify([matches, delivery.action, rule !== undefined]);
}

/** The draft once typing stops; one with other matches or another channel is taken at once. */
function useSettled(draft: MessageDraft): MessageDraft {
  const key = JSON.stringify(draft);
  const [settled, setSettled] = useState({ key, draft });
  const isOtherSource = sourceKeyOf(settled.draft) !== sourceKeyOf(draft);
  useEffect(() => {
    if (settled.key === key) return undefined;
    const settle = () => setSettled({ key, draft });
    const id = setTimeout(settle, isOtherSource ? 0 : RENDER_DELAY_MS);
    return () => clearTimeout(id);
  }, [draft, key, settled.key, isOtherSource]);
  return settled.draft;
}

function contextOf({ draft, place }: { draft: MessageDraft; place: RenderPlace }) {
  const name = draft.name || UNNAMED_AUTOMATION;
  if (!draft.rule) {
    return buildTemplateContext({
      ...place,
      trigger: { id: "preview", name, alertType: null },
      matches: [...draft.matches],
    });
  }
  const alert = graphAlertOf({ name, rule: draft.rule });
  return buildExampleGraphAlertTemplateContext({
    ...place,
    trigger: { name, alertType: null },
    graph: { name: alert.graphName },
    metricLabel: alert.metricLabel,
    condition: alert,
  });
}

/** Slack and webhook messages render in the browser, with the code the worker sends them with. */
async function renderMessage(input: {
  draft: MessageDraft;
  place: RenderPlace;
}): Promise<RenderedMessage | undefined> {
  const { delivery, templates, rule } = input.draft;
  const context = contextOf(input);
  const defaults = defaultsForSourceKind(rule ? "graphAlert" : "trace");
  if (delivery.action === "SEND_SLACK_MESSAGE") {
    const isBot = delivery.slackChannelId !== "";
    const { payload } = await renderTriggerSlack({
      templateType: resolveSlackTemplateType({
        configured: templates?.slackTemplateType,
        deliveryMethod: isBot ? "bot" : "webhook",
      }),
      template: templates?.slackTemplate ?? null,
      context,
      defaults,
      allowGatedBlocks: isBot,
    });
    return { channel: "slack", text: slackPayloadText(payload) };
  }
  if (delivery.action !== "SEND_WEBHOOK") return undefined;
  const { method, bodyTemplate, contentType } = webhookSettingsOf(delivery);
  const { body } = await renderWebhookBody({
    template: bodyTemplate,
    context,
    contentType,
    defaultBody: defaults.webhookBody,
  });
  return { channel: "webhook", method, url: delivery.url, body, contentType };
}

/** The Slack or webhook message of the draft; the latest render wins. */
function useRenderedMessage({
  draft,
  isRendered,
}: {
  draft: MessageDraft;
  isRendered: boolean;
}): MessagePreviewState {
  const host = useAutomationHost();
  const baseHost = host.appBaseUrl();
  const project = host.project();
  const name = project?.name ?? "";
  const slug = project?.slug ?? "";
  const [drawn, setDrawn] = useState<{ source: string; state: MessagePreviewState }>();
  const source = sourceKeyOf(draft);
  useEffect(() => {
    if (!isRendered) return undefined;
    let isCurrent = true;
    const settle = (next: MessagePreviewState) => {
      if (isCurrent) setDrawn({ source: sourceKeyOf(draft), state: next });
    };
    renderMessage({ draft, place: { baseHost, project: { name, slug } } })
      .then((message) => settle(message ? { kind: "ready", message } : { kind: "none" }))
      .catch(() => settle({ kind: "failed", words: "Couldn't draw this message." }));
    return () => {
      isCurrent = false;
    };
  }, [draft, isRendered, baseHost, name, slug]);
  return drawn?.source === source ? drawn.state : { kind: "loading" };
}

function emailInputOf({ projectId, name, templates, matches, rule }: MessageDraft) {
  const input: AutomationApiPreviewEmailInput = {
    projectId,
    trigger: { name: name || UNNAMED_AUTOMATION, alertType: null },
    draft: templates ?? {},
    graphAlert: rule ? graphAlertOf({ name, rule }) : null,
    report: null,
    ...(rule || matches.length === 0 ? {} : { matches: [...matches] }),
  };
  return input;
}

/**
 * The message the draft would send: an email drawn by the server that sends it, a Slack message
 * or a webhook request drawn here. A dataset has none.
 */
export function useMessagePreview({
  draft,
  isEnabled,
}: {
  draft: MessageDraft;
  isEnabled: boolean;
}): MessagePreviewState {
  const host = useAutomationHost();
  const settled = useSettled(draft);
  const { action } = settled.delivery;
  const isEmail = action === "SEND_EMAIL";
  const email = api.automation.previewTriggerEmail.useQuery(emailInputOf(settled), {
    enabled: isEnabled && isEmail,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const isDrawnHere = action === "SEND_SLACK_MESSAGE" || action === "SEND_WEBHOOK";
  const drawn = useRenderedMessage({ draft: settled, isRendered: isEnabled && isDrawnHere });

  if (!isEnabled || draft.delivery.action === "ADD_TO_DATASET") return { kind: "none" };
  if (sourceKeyOf(settled) !== sourceKeyOf(draft)) return { kind: "loading" };
  if (!isEmail) return drawn;
  if (email.error) {
    const failure = { error: email.error, fallbackTitle: "Couldn't draw this email." };
    return {
      kind: "failed",
      words: host.describeFailure(failure),
      retry: () => void email.refetch(),
    };
  }
  if (!email.data) return { kind: "loading" };
  return { kind: "ready", message: { channel: "email", ...email.data } };
}

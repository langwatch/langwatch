import {
  buildExampleGraphAlertTemplateContext,
  buildTemplateContext,
  defaultsForSourceKind,
  deriveWebhookContext,
  renderTriggerSlack,
  renderWebhookBody,
  resolveSlackTemplateType,
  TRACE_DEFAULTS_WITH_MESSAGE,
  type AutomationApiPreviewMatchedEmailInput,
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
const FAILED_TITLE = "Couldn't draw this message.";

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
  /** The stored automation's configured message; an email and an incoming webhook carry it. */
  message: string | null;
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

function matchContextOf({ draft, place }: { draft: MessageDraft; place: RenderPlace }) {
  return buildTemplateContext({
    ...place,
    trigger: { id: "preview", name: draft.name || UNNAMED_AUTOMATION, alertType: null },
    matches: [...draft.matches],
  });
}

function contextOf({ draft, place }: { draft: MessageDraft; place: RenderPlace }) {
  if (!draft.rule) return matchContextOf({ draft, place });
  const name = draft.name || UNNAMED_AUTOMATION;
  const alert = graphAlertOf({ name, rule: draft.rule });
  return buildExampleGraphAlertTemplateContext({
    ...place,
    trigger: { name, alertType: null },
    graph: { name: alert.graphName },
    metricLabel: alert.metricLabel,
    condition: alert,
  });
}

type RenderEmail = (
  input: AutomationApiPreviewMatchedEmailInput,
) => Promise<{ subject: string; html: string }>;

/** A Slack message: an incoming webhook's carries the configured message, a bot's does not. */
async function renderSlackText(input: { draft: MessageDraft; place: RenderPlace }) {
  const { draft } = input;
  const { delivery, templates, rule, message } = draft;
  const isBot = delivery.action === "SEND_SLACK_MESSAGE" && delivery.slackChannelId !== "";
  const slackTemplate = templates?.slackTemplate ?? null;
  const isWithMessage = !isBot && !rule;
  const { payload } = await renderTriggerSlack({
    templateType: resolveSlackTemplateType({
      configured: templates?.slackTemplateType,
      deliveryMethod: isBot ? "bot" : "webhook",
    }),
    template: slackTemplate,
    context: isWithMessage
      ? deriveWebhookContext({ context: matchContextOf(input), slackTemplate, message })
      : contextOf(input),
    defaults: isWithMessage
      ? TRACE_DEFAULTS_WITH_MESSAGE
      : defaultsForSourceKind(rule ? "graphAlert" : "trace"),
    allowGatedBlocks: isBot,
  });
  return slackPayloadText(payload);
}

/**
 * Slack and webhook messages render in the browser, with the code the worker sends them with; an
 * email is drawn by the server that sends it.
 */
async function renderMessage(input: {
  draft: MessageDraft;
  place: RenderPlace;
  renderEmail: RenderEmail;
}): Promise<RenderedMessage | undefined> {
  const { delivery, rule } = input.draft;
  if (delivery.action === "SEND_EMAIL") {
    const { subject, html } = await input.renderEmail(emailInputOf(input.draft));
    return { channel: "email", subject, html };
  }
  if (delivery.action === "SEND_SLACK_MESSAGE") {
    return { channel: "slack", text: await renderSlackText(input) };
  }
  if (delivery.action !== "SEND_WEBHOOK") return undefined;
  const { method, bodyTemplate, contentType } = webhookSettingsOf(delivery);
  const { body } = await renderWebhookBody({
    template: bodyTemplate,
    context: contextOf(input),
    contentType,
    defaultBody: defaultsForSourceKind(rule ? "graphAlert" : "trace").webhookBody,
  });
  return { channel: "webhook", method, url: delivery.url, body, contentType };
}

/** The draft's message; the latest render wins. */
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
  // The plain client, as an email holds trace text the browser's read cache should not keep.
  const { client } = api.useUtils();
  const [attempt, setAttempt] = useState(0);
  const [drawn, setDrawn] = useState<{ source: string; state: MessagePreviewState }>();
  const source = sourceKeyOf(draft);
  useEffect(() => {
    if (!isRendered) return undefined;
    let isCurrent = true;
    const settle = (next: MessagePreviewState) => {
      if (isCurrent) setDrawn({ source: sourceKeyOf(draft), state: next });
    };
    const retry = () => {
      setDrawn(undefined);
      setAttempt((count) => count + 1);
    };
    renderMessage({
      draft,
      place: { baseHost, project: { name, slug } },
      renderEmail: (input) => client.automation.previewMatchedEmail.mutate(input),
    })
      .then((message) => settle(message ? { kind: "ready", message } : { kind: "none" }))
      .catch((error: unknown) => {
        const words = host.describeFailure({ error, fallbackTitle: FAILED_TITLE });
        settle({ kind: "failed", words, retry });
      });
    return () => {
      isCurrent = false;
    };
  }, [draft, isRendered, baseHost, name, slug, client, host, attempt]);
  return drawn?.source === source ? drawn.state : { kind: "loading" };
}

function emailInputOf({ projectId, name, templates, message, matches, rule }: MessageDraft) {
  const input: AutomationApiPreviewMatchedEmailInput = {
    projectId,
    trigger: { name: name || UNNAMED_AUTOMATION, alertType: null },
    draft: templates ?? {},
    graphAlert: rule ? graphAlertOf({ name, rule }) : null,
    report: null,
    message: rule ? null : message,
    ...(rule || matches.length === 0 ? {} : { matches: [...matches] }),
  };
  return input;
}

/** The message the draft would send, drawn for its channel. A dataset has none. */
export function useMessagePreview({
  draft,
  isEnabled,
}: {
  draft: MessageDraft;
  isEnabled: boolean;
}): MessagePreviewState {
  const settled = useSettled(draft);
  const isMessage = settled.delivery.action !== "ADD_TO_DATASET";
  const drawn = useRenderedMessage({ draft: settled, isRendered: isEnabled && isMessage });

  if (!isEnabled || draft.delivery.action === "ADD_TO_DATASET") return { kind: "none" };
  if (sourceKeyOf(settled) !== sourceKeyOf(draft)) return { kind: "loading" };
  return drawn;
}

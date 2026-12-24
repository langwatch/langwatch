import {
  isSlackWebhookUrl,
  type AlertType,
  type SlackPayload,
} from "@langwatch/automation-contract";
import { ALERT_LINK_MARKER } from "@langwatch/automation-contract/alert-link";
import { DispatchError, extractHttpStatus, toDispatchError } from "@langwatch/eventing";
import { withLinkMarker } from "@langwatch/mail";
import type { TraceRecord } from "@langwatch/trace-contract";
import { z } from "zod";

import { tracePath } from "../../rules/automation-platform-url.rules.ts";
import {
  capDefaultMessage,
  truncateAtCodePoint,
} from "../../rules/trigger-default-message.rules.ts";

interface LinkedTrace {
  traceId?: string;
  graphId?: string;
  occurredAtMs?: number | null;
}

/** The link a trigger row points at: the custom graph, else the trace with its partition hint. */
function linkFor({
  baseHost,
  projectSlug,
  trace,
}: {
  baseHost: string;
  projectSlug: string;
  trace: LinkedTrace;
}): string {
  if (trace.graphId) {
    const url = `${baseHost}/${projectSlug}/analytics/custom/${trace.graphId}`;
    return withLinkMarker({ url, appBaseUrl: baseHost, marker: ALERT_LINK_MARKER });
  }
  if (trace.traceId) {
    const path = tracePath({ traceId: trace.traceId, occurredAtMs: trace.occurredAtMs });
    return withLinkMarker({
      url: `${baseHost}/${projectSlug}${path}`,
      appBaseUrl: baseHost,
      marker: ALERT_LINK_MARKER,
    });
  }
  return "#";
}

function displayTextFor(trace: LinkedTrace): string {
  return trace.graphId ? "View Graph" : (trace.traceId ?? "View");
}

function assertSlackWebhookUrl(url: string, triggerName: string): void {
  if (isSlackWebhookUrl(url)) return;
  throw new DispatchError({
    message: `Refusing to dispatch Slack webhook for trigger "${triggerName}": URL is not a genuine https://hooks.slack.com/services/ endpoint`,
    retryable: false,
    customerMessage:
      "That is not a Slack incoming webhook URL. It must start with https://hooks.slack.com/.",
  });
}

const REVOKED_WEBHOOK =
  "Slack no longer accepts this webhook: it was revoked or its app was removed. Create a new incoming webhook in Slack and paste its URL here.";

const SLACK_WEBHOOK_REFUSALS: Record<string, string> = {
  invalid_token: REVOKED_WEBHOOK,
  no_service: REVOKED_WEBHOOK,
  no_active_hooks: REVOKED_WEBHOOK,
  no_team: REVOKED_WEBHOOK,
  team_disabled: REVOKED_WEBHOOK,
  channel_not_found:
    "The channel this webhook posts to no longer exists. Create a new incoming webhook for an active channel.",
  channel_is_archived:
    "The channel this webhook posts to is archived. Create a new incoming webhook for an active channel.",
  action_prohibited: "A Slack admin has blocked this webhook from posting.",
  posting_to_general_channel_denied:
    "Only Slack admins can post to this channel. Create the webhook for another channel.",
};

const slackWebhookErrorSchema = z.object({
  code: z.string(),
  original: z
    .object({ response: z.object({ status: z.number(), data: z.unknown() }).optional() })
    .optional(),
});

/** What the author can do about an incoming-webhook failure; empty when Slack is silent. */
export function findSlackWebhookErrorExplanation(error: unknown): string[] {
  const parsed = slackWebhookErrorSchema.safeParse(error);
  if (!parsed.success) return [];
  if (parsed.data.code === "slack_webhook_request_error") {
    return ["Slack could not be reached. Try again in a moment."];
  }
  const response = parsed.data.original?.response;
  if (!response) return [];
  const refusal =
    typeof response.data === "string" ? SLACK_WEBHOOK_REFUSALS[response.data.trim()] : undefined;
  if (refusal) return [refusal];
  if ([403, 404, 410].includes(response.status)) return [REVOKED_WEBHOOK];
  if (response.status === 429) {
    return ["Slack is rate limiting this webhook. Try again in a minute."];
  }
  if (response.status >= 500) return ["Slack is having trouble right now. Try again shortly."];
  return [];
}

/** Names the HTTP status Slack answered, when it answered, so the log says why it failed. */
function slackDispatchFailure({ triggerName, error }: { triggerName: string; error: unknown }) {
  const status = extractHttpStatus(error);
  const answered = status === undefined ? "" : ` (HTTP ${status})`;
  return `Slack webhook dispatch failed for trigger "${triggerName}"${answered}`;
}

interface SlackWebhookTransport {
  send(payload: SlackPayload & { username?: string; icon_emoji?: string }): Promise<void>;
}

interface SlackWebhookRequest {
  triggerWebhook: string;
  triggerData: TriggerData[];
  triggerName: string;
  projectSlug: string;
  triggerType: AlertType | null;
  triggerMessage: string;
  /** External app origin supplied by process configuration. */
  baseHost: string;
}

interface RenderedSlackMessageRequest {
  triggerWebhook: string;
  triggerName: string;
  payload: SlackPayload;
}

/** Each trace value a default message shows, as the default Slack template cuts it. */
const MAX_FIELD_CHARS = 200;
/** Events listed per trace in a default message. */
const MAX_EVENTS_PER_TRACE = 5;
/** Under Slack's 40,000-character limit on a message's text, which refuses a longer one. */
const MAX_TEXT_CHARS = 39_000;

const filterText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return truncateAtCodePoint({ text, max: MAX_FIELD_CHARS });
};

/**
 * Minimal Slack mrkdwn escaping: only three HTML-ish control characters
 * need escaping, stopping trace content from forging links/formatting.
 * https://api.slack.com/reference/surfaces/formatting#escaping
 */
const escapeMrkdwn = (value: unknown): string =>
  filterText(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface TriggerData {
  traceId?: string;
  graphId?: string;
  input: string;
  output: string;
  fullTrace: TraceRecord;
}

function formatTraceLinks({
  triggerData,
  triggerMessage,
  projectSlug,
  baseHost,
}: Pick<
  SlackWebhookRequest,
  "triggerData" | "triggerMessage" | "projectSlug" | "baseHost"
>): string[] {
  const traceIds = triggerData
    .map((data) => {
      return {
        traceId: data.traceId,
        graphId: data.graphId,
        occurredAtMs: data.fullTrace?.timestamps?.started_at,
        input: data.input,
        output: data.output,
        events: data.fullTrace?.events ?? [],
      };
    })
    .slice(0, 10);

  const traceLinks = traceIds.map((trace) => {
    const isCustomGraph = !!trace.graphId;

    return `\n<${linkFor({ baseHost, projectSlug, trace })}|${displayTextFor(trace)}>
    ${
      !triggerMessage && !isCustomGraph
        ? ` \n*Input:* ${escapeMrkdwn(trace.input)}
    \n*Output:* ${escapeMrkdwn(trace.output)}\n`
        : ""
    }
      ${
        !isCustomGraph &&
        (trace.events ?? [])
          .slice(0, MAX_EVENTS_PER_TRACE)
          .map((event) => {
            return `\n*Event Type:* ${escapeMrkdwn(event.event_type)}
          ${Object.entries(event.metrics || {})
            .map(([key, value]) => `\n*${escapeMrkdwn(key)}:* ${escapeMrkdwn(value)}`)
            .join("")}
          ${Object.entries(event.event_details || {})
            .map(([key, value]) => `\n*${escapeMrkdwn(key)}:* ${escapeMrkdwn(value)}`)
            .join("")}
          \n-------------------`;
          })
          .join("")
      }
     `;
  });
  return traceLinks;
}

/** Drops whole traces from the end, so no link is cut, until the text fits Slack's limit. */
function fitWholeTraces({
  header,
  traceLinks,
  total,
}: {
  header: string;
  traceLinks: string[];
  /** Every trace that matched, the ones past the listed ten included. */
  total: number;
}): string {
  let text = header;
  for (const [index, link] of traceLinks.entries()) {
    const left = total - index;
    if (text.length + link.length > MAX_TEXT_CHARS - 100) {
      return `${text}\n…and ${left} more ${left === 1 ? "trace" : "traces"}`;
    }
    text += link;
  }
  return truncateAtCodePoint({ text, max: MAX_TEXT_CHARS });
}

async function deliverSlackWebhook(
  {
    triggerWebhook,
    triggerData,
    triggerName,
    projectSlug,
    triggerType,
    triggerMessage,
    baseHost,
  }: SlackWebhookRequest,
  transport: SlackWebhookTransport,
): Promise<void> {
  // Defense-in-depth: never dispatch to anything that is not a genuine Slack
  // incoming-webhook endpoint, even if an older trigger stored an arbitrary
  // URL before the slackActionParamsSchema check landed. A bad URL can never
  // become valid on retry, so the shared guard classifies this non-retryable.
  assertSlackWebhookUrl(triggerWebhook, triggerName);

  const traceLinks = formatTraceLinks({ triggerData, triggerMessage, projectSlug, baseHost });

  const alertIcon = (alertType: AlertType | null) => {
    switch (alertType) {
      case "INFO":
        return "ℹ️";
      case "WARNING":
        return "⚠️";
      case "CRITICAL":
        return "🔴";
      default:
        return "🔔";
    }
  };

  const message = capDefaultMessage(triggerMessage);
  const header = `${alertIcon(triggerType)} LangWatch Trigger - *${triggerName}*
       ${message ? `\n\n*Msg:* ${message}` : ""}
      \n`;

  try {
    await transport.send({
      text: fitWholeTraces({ header, traceLinks, total: triggerData.length }),
      username: "LangWatch",
      icon_emoji: ":robot_face:",
    });
  } catch (err) {
    throw toDispatchError(err, {
      message: slackDispatchFailure({ triggerName, error: err }),
      customerMessage: findSlackWebhookErrorExplanation(err)[0],
    });
  }
}

/**
 * Sends a pre-rendered (customer-authored, ADR-036) Slack payload. Mirrors
 * `sendSlackWebhook`'s guards and DispatchError classification exactly
 * (same host guard, same toDispatchError wrap), already rendered.
 */
async function deliverRenderedSlackMessage(
  { triggerWebhook, triggerName, payload }: RenderedSlackMessageRequest,
  transport: SlackWebhookTransport,
): Promise<void> {
  assertSlackWebhookUrl(triggerWebhook, triggerName);

  try {
    await transport.send(payload);
  } catch (err) {
    throw toDispatchError(err, {
      message: slackDispatchFailure({ triggerName, error: err }),
      customerMessage: findSlackWebhookErrorExplanation(err)[0],
    });
  }
}

/** Process-owned Slack webhook adapter. The host supplies the destination
 * transport factory once at composition time; delivery policy remains in the
 * Automation package. */
export class SlackWebhookDeliveryChannel {
  private constructor(private readonly transportFor: (webhook: string) => SlackWebhookTransport) {}

  static create(
    transportFor: (webhook: string) => SlackWebhookTransport,
  ): SlackWebhookDeliveryChannel {
    return new SlackWebhookDeliveryChannel(transportFor);
  }

  deliver(input: SlackWebhookRequest): Promise<void> {
    return deliverSlackWebhook(input, this.transportFor(input.triggerWebhook));
  }

  deliverRendered(input: RenderedSlackMessageRequest): Promise<void> {
    return deliverRenderedSlackMessage(input, this.transportFor(input.triggerWebhook));
  }
}

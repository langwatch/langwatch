import type { TriggerSummary } from "../trigger.queries.ts";
import { TRACE_TRIGGER_DEFAULTS } from "./defaults.ts";
import type { TemplateContext } from "./template-context.ts";

/**
 * Whether a delivery without its own template renders the default the editor previews and tests.
 * An automation made from filters, a migrated one included, keeps the legacy layout.
 * Spec: modules/automation/specs/trigger-match-preview.feature.
 */
export function rendersDefaultLayout(
  trigger: Pick<TriggerSummary, "query" | "queryMigration">,
): boolean {
  return (trigger.query ?? null) !== null && (trigger.queryMigration ?? null) === null;
}

/** A default render's context with the automation's configured message beside it. */
export type TemplateContextWithMessage = TemplateContext & { message: string };

/**
 * The trace defaults with the configured message after the matches, for a digest that leaves
 * the legacy layout (which shows the message) to carry the ceiling notice.
 */
export const TRACE_DEFAULTS_WITH_MESSAGE = {
  emailSubject: TRACE_TRIGGER_DEFAULTS.emailSubject,
  emailBody: `${TRACE_TRIGGER_DEFAULTS.emailBody}
{% if message != "" %}

**Message:** {{ message }}
{% endif %}`,
  slackString: `${TRACE_TRIGGER_DEFAULTS.slackString}{% if message != "" %}

*Msg:* {{ message }}{% endif %}`,
  slackBlockKit: withBlockKitMessage(TRACE_TRIGGER_DEFAULTS.slackBlockKit),
} as const;

/** The Block Kit default with a section holding the configured message ahead of its divider. */
function withBlockKitMessage(template: string): string {
  const divider = `  {
    "type": "divider"
  },`;
  if (!template.includes(divider)) throw new Error("the Block Kit default has no divider");
  const section = `  {% if message != "" %}
  {
    "type": "section",
    "text": { "type": "mrkdwn", "text": {{ message | mrkdwn_escape | prepend: "*Msg:* " | json }} }
  },
  {% endif %}
`;
  return template.replace(divider, `${section}${divider}`);
}

/** The configured message a default render shows, leaving most of Slack's 40,000 to the matches. */
export const MAX_DEFAULT_MESSAGE_CHARS = 3_000;

/** Cuts at a code point, never between the two halves of a surrogate pair (an emoji). */
export function truncateAtCodePoint({ text, max }: { text: string; max: number }): string {
  if (text.length <= max) return text;
  const lead = text.charCodeAt(max - 1);
  const end = lead >= 0xd800 && lead <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, end)}…`;
}

/** The configured message a default render shows, empty when unset. */
export function capDefaultMessage(message: string | null): string {
  return truncateAtCodePoint({ text: message ?? "", max: MAX_DEFAULT_MESSAGE_CHARS });
}

/** Matches a default Slack digest lists, as many as the legacy message shows. */
export const MAX_DEFAULT_LISTED_MATCHES = 10;

/** A default digest's context listing at most ten matches; the rest join the unlisted count. */
export function listDefaultMatches(context: TemplateContext): TemplateContext {
  const dropped = context.matches.length - MAX_DEFAULT_LISTED_MATCHES;
  if (dropped <= 0) return context;
  return {
    ...context,
    matches: context.matches.slice(0, MAX_DEFAULT_LISTED_MATCHES),
    digest: { ...context.digest, unlisted: context.digest.unlisted + dropped },
  };
}

export function deriveContextWithMessage({
  context,
  message,
}: {
  context: TemplateContext;
  message: string | null;
}): TemplateContextWithMessage {
  return { ...context, message: message ?? "" };
}

/** A webhook render's context: the default one is cut to fit Slack, a custom one is as written. */
export function deriveWebhookContext({
  context,
  slackTemplate,
  message,
}: {
  context: TemplateContext;
  slackTemplate: string | null;
  message: string | null;
}): TemplateContextWithMessage {
  if (slackTemplate !== null) return deriveContextWithMessage({ context, message });
  return deriveContextWithMessage({
    context: listDefaultMatches(context),
    message: capDefaultMessage(message),
  });
}

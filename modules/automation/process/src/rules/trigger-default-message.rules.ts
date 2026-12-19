import { TRACE_TRIGGER_DEFAULTS, type TemplateContext } from "@langwatch/automation-contract";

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

export function deriveContextWithMessage({
  context,
  message,
}: {
  context: TemplateContext;
  message: string | null;
}): TemplateContextWithMessage {
  return { ...context, message: message ?? "" };
}

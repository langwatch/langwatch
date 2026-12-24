/** A rendered Slack payload as mrkdwn text, so a Block Kit message can be read inside the app. */

type SlackPayload = { text: string } | { blocks: Record<string, unknown>[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A text object's string, or a text given as a plain string. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  return isRecord(value) && typeof value.text === "string" ? value.text : "";
}

/** A context's texts, or an action row's button labels, linked where the button has a URL. */
function elementText(element: unknown): string {
  if (!isRecord(element)) return "";
  const text = textOf(element.text);
  return typeof element.url === "string" && text ? `<${element.url}|${text}>` : text;
}

function blockText(block: Record<string, unknown>): string {
  if (block.type === "header") return `*${textOf(block.text)}*`;
  const fields = Array.isArray(block.fields) ? block.fields.map(textOf) : [];
  const elements = Array.isArray(block.elements) ? block.elements.map(elementText) : [];
  return [textOf(block.text), ...fields, elements.filter(Boolean).join(" · ")]
    .filter(Boolean)
    .join("\n");
}

export function slackPayloadText(payload: SlackPayload): string {
  if (!("blocks" in payload)) return payload.text;
  return payload.blocks.map(blockText).filter(Boolean).join("\n\n");
}

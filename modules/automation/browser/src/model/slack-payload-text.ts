/** A rendered Slack payload as mrkdwn text, so a Block Kit message can be read inside the app. */

type SlackPayload = { text: string } | { blocks: Record<string, unknown>[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A text object's string, or a text given as a plain string. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  return isRecord(value) && typeof value.text === "string" ? value.text : "";
}

/** A context's text, a button's label or a rich text run, linked where it has a URL. */
function elementText(element: unknown): string {
  if (!isRecord(element)) return "";
  if (Array.isArray(element.elements)) {
    return element.elements.map(elementText).join(element.type === "rich_text_list" ? "\n" : "");
  }
  const url = typeof element.url === "string" ? element.url : "";
  const text = textOf(element.text);
  return url ? `<${url}|${text || url}>` : text;
}

function blockText(block: Record<string, unknown>): string {
  if (block.type === "header") return `*${textOf(block.text)}*`;
  const fields = Array.isArray(block.fields) ? block.fields.map(textOf) : [];
  const elements = Array.isArray(block.elements) ? block.elements.map(elementText) : [];
  const joint = block.type === "rich_text" ? "\n" : " · ";
  return [textOf(block.text), ...fields, elements.filter(Boolean).join(joint)]
    .filter(Boolean)
    .join("\n");
}

export function slackPayloadText(payload: SlackPayload): string {
  if (!("blocks" in payload)) return payload.text;
  return payload.blocks.map(blockText).filter(Boolean).join("\n\n");
}

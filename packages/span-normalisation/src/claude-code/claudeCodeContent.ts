import { isRecord } from "../canonicalGuard.ts";
import { capPayloadString } from "../tracePayloadCap.ts";

/** The display text one content block contributes, or "" when it contributes none. */
function contentBlockToText(block: unknown): string {
  if (typeof block === "string") return block;
  if (!isRecord(block)) return "";

  if (block.type === "text") return typeof block.text === "string" ? block.text : "";
  if (block.type === "tool_result") return contentToText(block.content);
  if (block.type === "tool_use" && typeof block.name === "string") {
    return `[tool_use: ${block.name}]`;
  }

  return "";
}

/**
 * The role a request message reads as: a user turn made only of `tool_result` blocks is the
 * tools answering, not the person, so it reads as `tool` and never as a prompt.
 */
function requestMessageRole({ role, content }: { role: unknown; content: unknown }): string {
  const named = typeof role === "string" ? role : "user";
  if (named !== "user" || !Array.isArray(content) || content.length === 0) return named;
  return content.every((block) => isRecord(block) && block.type === "tool_result") ? "tool" : named;
}

/**
 * Flatten one Anthropic message `content` to display text. Text/tool_result
 * blocks contribute their text; tool_use renders as `[tool_use: name]` so
 * the turn reads as conversation; thinking/images carry no text and drop.
 */
export function contentToText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }

  const parts: string[] = [];
  for (const block of content) {
    const text = contentBlockToText(block);
    if (text.length > 0) parts.push(text);
  }

  return parts.join("\n\n");
}

/** One message of a request, as display text. */
interface DisplayMessage {
  role: string;
  content: string;
}

/**
 * A request turn as one message. A turn holding tool results beside other blocks reads as `tool`
 * and says in `mixed` which role it was sent under and which text is whose: a reader that misses
 * `mixed` hides the turn with the other tool messages instead of showing a result as typed text.
 */
export interface RequestTurnMessage extends DisplayMessage {
  mixed?: { role: string; parts: DisplayMessage[] };
}

/** One request turn as a message, or null when its blocks carry no text. */
export function requestTurnToMessage({
  role,
  content,
}: {
  role: unknown;
  content: unknown;
}): RequestTurnMessage | null {
  const text = contentToText(content);
  if (text.length === 0) return null;
  const readsAs = requestMessageRole({ role, content });
  if (readsAs === "tool" || !Array.isArray(content)) return { role: readsAs, content: text };

  const parts = turnPartsByWriter({ role: readsAs, blocks: content });
  if (!parts.some((part) => part.role === "tool")) return { role: readsAs, content: text };

  return { role: "tool", content: text, mixed: { role: readsAs, parts } };
}

/** A turn's text in block order, each run of `tool_result` blocks under `tool`. */
function turnPartsByWriter({
  role,
  blocks,
}: {
  role: string;
  blocks: readonly unknown[];
}): DisplayMessage[] {
  const parts: DisplayMessage[] = [];
  for (const block of blocks) {
    const text = contentBlockToText(block);
    if (text.length === 0) continue;

    const writer = isRecord(block) && block.type === "tool_result" ? "tool" : role;
    const last = parts.at(-1);
    if (last?.role === writer) last.content += `\n\n${text}`;
    else parts.push({ role: writer, content: text });
  }

  return parts;
}

/**
 * The request's tool definitions as a compact system-side message: name and
 * first description line per tool — where MCP servers and skills show up in
 * what the session pays for. Previously the whole array was silently dropped.
 */
export function buildToolDefinitionsMessage(
  tools: unknown,
): { role: string; content: string } | null {
  if (!Array.isArray(tools)) {
    return null;
  }
  const lines = tools.map(formatToolDefinitionLine).filter((line): line is string => line !== null);
  if (lines.length === 0) {
    return null;
  }
  return {
    role: "system",
    content: capPayloadString(
      `[tools available: ${lines.length}]\n${lines.join("\n")}`,
      void 0,
      "tool_definitions",
    ),
  };
}

/** One tool as `name: first description line`, or null if it has no name. */
function formatToolDefinitionLine(tool: unknown): string | null {
  if (!isRecord(tool)) {
    return null;
  }
  const { name, description } = tool;
  if (typeof name !== "string" || name.length === 0) {
    return null;
  }
  let summary = "";
  if (typeof description === "string") {
    summary = (description.split("\n", 1)[0] ?? "").trim();
  }
  return summary ? `${name}: ${summary}` : name;
}

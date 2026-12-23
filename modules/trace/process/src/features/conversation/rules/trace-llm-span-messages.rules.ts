import { extractSystemInstructions, type PromptStudioSpanResult } from "@langwatch/trace-contract";

type ChatMessage = PromptStudioSpanResult["messages"][number];

/** How one attribute's turns are read: the role they default to, and what the viewer may see. */
interface TurnReading {
  defaultRole: "user" | "assistant";
  show: (value: unknown) => unknown;
}

/** A record's text as the viewer may read it, judged with the fields that mark a tool turn. */
function shownText({
  record,
  field,
  show,
}: {
  record: object;
  field: "content" | "value";
  show: TurnReading["show"];
}): string {
  const shown = show(record) as Record<typeof field, string> | string;

  return typeof shown === "string" ? shown : shown[field];
}

/** One decoded turn, or nothing when the value carried no string content. */
function toTurn(value: unknown, { defaultRole, show }: TurnReading): ChatMessage | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const { content, role } = value as { content?: unknown; role?: unknown };
  if (typeof content !== "string") {
    return null;
  }

  return {
    role: (typeof role === "string" ? role : defaultRole) as ChatMessage["role"],
    content: shownText({ record: value, field: "content", show }),
  };
}

/**
 * The turns a decoded payload holds, in the three shapes emitters send: a typed chat-messages
 * envelope, a bare array, or a single message object. Roles are normalized the same way in each,
 * so an item with a missing or non-string role always takes the default.
 */
function turnsOf(parsed: unknown, reading: TurnReading): ChatMessage[] {
  const { defaultRole, show } = reading;
  const envelope = parsed as { type?: unknown; value?: unknown } | null;
  const items =
    envelope && typeof parsed === "object" && envelope.type === "chat_messages"
      ? envelope.value
      : parsed;
  if (Array.isArray(items)) {
    return items.map((item) => toTurn(item, reading)).filter((turn) => turn !== null);
  }

  const single = toTurn(parsed, reading);
  if (single) {
    return [single];
  }

  if (envelope && typeof parsed === "object" && typeof envelope.value === "string") {
    return [{ role: defaultRole, content: shownText({ record: envelope, field: "value", show }) }];
  }

  return typeof parsed === "string" ? [{ role: defaultRole, content: show(parsed) as string }] : [];
}

/**
 * Decodes one attribute's turns onto `out`. A payload that parses but yields no turns falls back
 * to a single raw-content turn: visible and ugly beats invisible and lost, and without it the
 * attribute would be silently dropped from the playground resume.
 */
function pushDecoded(out: ChatMessage[], raw: string, reading: TurnReading): void {
  const rawTurn = (): ChatMessage => ({
    role: reading.defaultRole,
    content: reading.show(raw) as string,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    out.push(rawTurn());

    return;
  }

  const turns = turnsOf(parsed, reading);
  out.push(...(turns.length > 0 ? turns : [rawTurn()]));
}

/** The attributes each side's messages are read from: the first one present wins. */
const MESSAGE_ATTRIBUTES: readonly (Pick<TurnReading, "defaultRole"> & {
  keys: readonly string[];
})[] = [
  { defaultRole: "user", keys: ["gen_ai.input.messages", "gen_ai.prompt", "langwatch.input"] },
  {
    defaultRole: "assistant",
    keys: ["gen_ai.completion", "gen_ai.output.messages", "langwatch.output"],
  },
];

/**
 * Parses an LLM span's input and output message attributes into one flat ordered list.
 * Unrecognized shapes become a turn. `redact` sees each captured message whole, since a turn
 * keeps only its role and content and a tool message may be marked by another field.
 */
export function parseLLMSpanMessages(
  attrs: Record<string, unknown>,
  redact: (attributes: Record<string, unknown>) => Record<string, unknown> = (same) => same,
): ChatMessage[] {
  const messages: ChatMessage[] = [];

  for (const { defaultRole, keys } of MESSAGE_ATTRIBUTES) {
    const key = keys.find((candidate) => attrs[candidate] != null);
    if (!key || !attrs[key]) continue;
    const show = (value: unknown): unknown => redact({ [key]: value })[key];
    pushDecoded(messages, attrs[key] as string, { defaultRole, show });
  }

  return messages;
}

/**
 * The system prompt field of an LLM span: the prompt canonicalisation lifted into
 * `gen_ai.system_instructions`, else an opening system message, else no field. A later
 * system turn (retrieved passages) is conversation content, not the prompt.
 */
export function systemPromptFieldOfLlmSpan({
  attrs,
  messages,
}: {
  attrs: Record<string, unknown>;
  messages: ChatMessage[];
}): { systemPrompt?: ChatMessage["content"] } {
  const lifted = extractSystemInstructions(attrs);
  if (lifted !== null) return { systemPrompt: lifted };
  const first = messages[0];
  return first?.role === "system" ? { systemPrompt: first.content } : {};
}

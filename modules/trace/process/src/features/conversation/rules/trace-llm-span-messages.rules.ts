import { extractSystemInstructions, type PromptStudioSpanResult } from "@langwatch/trace-contract";

type ChatMessage = PromptStudioSpanResult["messages"][number];

/** One attribute's payload: as captured, and as the viewer may read it. */
interface Payload {
  captured: unknown;
  shown: unknown;
}

/** The side of a conversation an attribute holds, which names who speaks a turn without a role. */
interface TurnReading {
  defaultRole: "user" | "assistant";
}

/** What a hidden turn reads: a record with nothing safe in it is shown as text or as a value. */
function shownText(shown: unknown): string {
  if (typeof shown === "string") return shown;
  const { content, value } = (shown ?? {}) as { content?: unknown; value?: unknown };
  if (typeof content === "string") return content;

  return typeof value === "string" ? value : "[REDACTED]";
}

/** One decoded turn, or nothing when the value carried no string content. */
function toTurn({ captured, shown }: Payload, { defaultRole }: TurnReading): ChatMessage | null {
  if (!captured || typeof captured !== "object") {
    return null;
  }

  const { content, role } = captured as { content?: unknown; role?: unknown };
  if (typeof content !== "string") {
    return null;
  }

  return {
    role: (typeof role === "string" ? role : defaultRole) as ChatMessage["role"],
    content: shownText(shown),
  };
}

/** The items of a typed chat-messages envelope, or the payload itself. */
function openEnvelope(payload: unknown): unknown {
  const envelope = payload as { type?: unknown; value?: unknown } | null;

  return envelope && typeof payload === "object" && envelope.type === "chat_messages"
    ? envelope.value
    : payload;
}

/**
 * The turns a decoded payload holds, in the three shapes emitters send: a typed chat-messages
 * envelope, a bare array, or a single message object. The captured payload says which turns there
 * are and who speaks them; each one's text is the shown payload's, whose lists keep their length.
 */
function turnsOf({ captured, shown }: Payload, reading: TurnReading): ChatMessage[] {
  const { defaultRole } = reading;
  const items = openEnvelope(captured);
  if (Array.isArray(items)) {
    const opened = openEnvelope(shown);
    const shownItems: readonly unknown[] | undefined = Array.isArray(opened) ? opened : undefined;

    return items
      .map((item, index) =>
        toTurn({ captured: item, shown: shownItems ? shownItems[index] : opened }, reading),
      )
      .filter((turn) => turn !== null);
  }

  const single = toTurn({ captured, shown }, reading);
  if (single) {
    return [single];
  }

  const envelope = captured as { value?: unknown } | null;
  const holdsText =
    typeof captured === "string" ||
    (envelope && typeof captured === "object" && typeof envelope.value === "string");

  return holdsText ? [{ role: defaultRole, content: shownText(shown) }] : [];
}

/** A shown payload decoded; a placeholder that took its place is no JSON and stays a string. */
function decodeShown(shown: unknown): unknown {
  try {
    return JSON.parse(shown as string) as unknown;
  } catch {
    return shown;
  }
}

/**
 * Decodes one attribute's turns onto `out`. A payload that parses but yields no turns falls back
 * to a single raw-content turn: visible and ugly beats invisible and lost, and without it the
 * attribute would be silently dropped from the playground resume.
 */
function pushDecoded({
  out,
  raw,
  shown,
  reading,
}: {
  out: ChatMessage[];
  raw: string;
  shown: string;
  reading: TurnReading;
}): void {
  const rawTurn: ChatMessage = { role: reading.defaultRole, content: shown };
  let captured: unknown;
  try {
    captured = JSON.parse(raw);
  } catch {
    out.push(rawTurn);

    return;
  }

  const turns = turnsOf({ captured, shown: decodeShown(shown) }, reading);
  out.push(...(turns.length > 0 ? turns : [rawTurn]));
}

/** The attributes each side's messages are read from: the first one present wins. */
const MESSAGE_ATTRIBUTES: readonly (TurnReading & { keys: readonly string[] })[] = [
  { defaultRole: "user", keys: ["gen_ai.input.messages", "gen_ai.prompt", "langwatch.input"] },
  {
    defaultRole: "assistant",
    keys: ["gen_ai.completion", "gen_ai.output.messages", "langwatch.output"],
  },
];

/**
 * Parses an LLM span's input and output message attributes into one flat ordered list.
 * Unrecognized shapes become a turn. `redact` sees each attribute whole and before it is taken
 * apart, as a tool message may be marked by another field or by another message.
 */
export function parseLLMSpanMessages(
  attrs: Record<string, unknown>,
  redact: (attributes: Record<string, unknown>) => Record<string, unknown> = (same) => same,
): ChatMessage[] {
  const messages: ChatMessage[] = [];

  for (const { defaultRole, keys } of MESSAGE_ATTRIBUTES) {
    const key = keys.find((candidate) => attrs[candidate] != null);
    if (!key || !attrs[key]) continue;
    const raw = attrs[key] as string;
    const shown = redact({ [key]: raw })[key] as string;
    pushDecoded({ out: messages, raw, shown, reading: { defaultRole } });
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

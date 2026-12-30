import {
  isMessageLike,
  isRecord,
  isReplyTextPart,
  isUnknownArray,
  type MessageLike,
  stringifySafely,
} from "./canonicalGuard.ts";

/**
 * Extracts text content from a single message object.
 * Handles multiple message formats: OpenAI, Anthropic/Strands, Mastra parts, and generic.
 */
export const extractMessageContentText = (message: unknown): string | null => {
  if (!isRecord(message)) {
    return typeof message === "string" ? message : null;
  }

  const msg = message;

  if (typeof msg.content === "string") {
    return msg.content;
  }

  if (isUnknownArray(msg.content)) {
    const texts = extractTextsFromParts(msg.content);
    if (texts.length > 0) {
      return texts.join("\n");
    }
  }

  // Object with numeric keys (reconstructed from flattened OTEL attributes like
  // gen_ai.prompt.0.content.0.text → {"0": {"text": "..."}} instead of [{"text": "..."}])
  if (isObjectWithNumericKeys(msg.content)) {
    const texts = extractTextsFromParts(numericKeysToArray(msg.content));
    if (texts.length > 0) {
      return texts.join("\n");
    }
  }

  if (isUnknownArray(msg.parts)) {
    const texts = extractTextsFromParts(msg.parts);
    if (texts.length > 0) {
      return texts.join("\n");
    }
  }

  if (typeof msg.text === "string") {
    return msg.text;
  }

  if (typeof msg.value === "string") {
    return msg.value;
  }

  return null;
};

const extractTextsFromParts = (parts: unknown[]): string[] => {
  return parts.flatMap(extractTextsFromPart);
};

/** A tool call's input, stringified, or nothing when it will not serialise. */
const toolInputTexts = (input: unknown): string[] => {
  const text = stringifySafely(input);

  return text === null ? [] : [text];
};

/** The Bedrock-shaped `toolResult.content` blocks, or nothing when the part carries none. */
const bedrockToolResultTexts = (part: Record<string, unknown>): string[] => {
  const toolResultContent = isRecord(part.toolResult) ? part.toolResult.content : undefined;
  if (!isUnknownArray(toolResultContent)) return [];

  return joinExtractedTexts(extractBedrockToolResult(toolResultContent));
};

const BLOB_BYTES = /^(data:|[A-Za-z0-9+/\r\n]+={0,2}$)/;

/** A GenAI `blob` is a file: its base64 or data URL adds no text, a text file's plain text does. */
const blobTexts = (content: unknown): string[] => {
  if (typeof content !== "string" || BLOB_BYTES.test(content)) return [];

  return [content];
};

const extractTextsFromPart = (part: unknown): string[] => {
  if (typeof part === "string") {
    return [part];
  }
  if (!isRecord(part)) {
    return [];
  }

  if (typeof part.text === "string") {
    return isReplyTextPart(part) ? [part.text] : [];
  }
  if (part.type === "blob") {
    return blobTexts(part.content);
  }
  if (typeof part.content === "string") {
    return [part.content];
  }
  if (part.type === "thinking" && typeof part.thinking === "string") {
    return [part.thinking];
  }
  if (part.type === "tool_use" && part.input != null) {
    return toolInputTexts(part.input);
  }
  if (part.type === "tool_result" && isUnknownArray(part.content)) {
    return joinExtractedTexts(extractTextsFromParts(part.content));
  }
  if (isRecord(part.toolUse) && part.toolUse.input != null) {
    return toolInputTexts(part.toolUse.input);
  }

  return bedrockToolResultTexts(part);
};

const joinExtractedTexts = (texts: string[]): string[] => {
  return texts.length === 0 ? [] : [texts.join("\n")];
};

const extractBedrockToolResult = (blocks: unknown[]): string[] => {
  return blocks.flatMap((block) => {
    // Key presence matters: `{ json: null }` is a valid union member.
    if (isRecord(block) && "json" in block) {
      const json = stringifySafely(block.json);
      return json === null ? [] : [json];
    }

    return extractTextsFromPart(block);
  });
};

/**
 * Extracts the text content of the last user message from an array of messages.
 * Iterates backwards to find the most recent user message.
 */
export const extractLastUserMessageText = (messages: unknown): string | null => {
  if (!Array.isArray(messages)) {
    return null;
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!isRecord(msg) || msg.role !== "user") {
      continue;
    }
    const text = extractMessageContentText(msg);
    if (text) {
      return text;
    }
  }
  return null;
};

/**
 * Extracts text from a content block, handling both standard ({type:"text", text:"..."})
 * and pi-ai/Vercel AI SDK style ({type:"text", content:"..."}).
 */
const extractTextFromBlock = (p: unknown): string | null => {
  if (!isRecord(p)) {
    return null;
  }
  if (typeof p.text === "string") {
    return p.text;
  }
  if (typeof p.content === "string") {
    return p.content;
  }
  return null;
};

/**
 * Gets the content array from a message, checking both `content` and `parts`
 * (Vercel AI SDK / pi-ai use `parts` instead of `content`).
 */
const getMessageContentOrParts = (msg: MessageLike): unknown => msg.content ?? msg.parts;

export const extractSystemInstructionFromMessages = (messages: unknown): string | null => {
  if (!Array.isArray(messages) || messages.length === 0) {
    return null;
  }

  const first = messages[0];
  const isSystemMessage = isMessageLike(first) && isSystemRole(first.role);
  if (!isSystemMessage) {
    return null;
  }

  const content = getMessageContentOrParts(first);
  if (content == null) {
    return null;
  }

  if (typeof content === "string") {
    return content;
  }

  if (isUnknownArray(content)) {
    const texts = content.map(extractTextFromBlock).filter((p): p is string => p !== null);

    const extracted = texts.join("");
    return extracted.length > 0 ? extracted : null;
  }

  return null;
};

/**
 * True for the roles that carry SYSTEM instructions: the standard "system"
 * and the OpenAI Responses-dialect "developer" spelling. One predicate shared
 * by extraction and stripping so the two can never disagree on what counts.
 */
const isSystemRole = (role: unknown): boolean => role === "system" || role === "developer";

/**
 * Removes the first system-role message, the one extractSystemInstructionFromMessages
 * lifts into `gen_ai.system_instructions`. Later system turns (retrieved passages, injected
 * notes) are conversation content and stay.
 */
export const stripLiftedSystemMessage = (messages: unknown[]): unknown[] => {
  const index = messages.findIndex((m) => isRecord(m) && isSystemRole(m.role));
  return index === -1 ? messages : messages.filter((_, i) => i !== index);
};

/**
 * Best-effort "messages" decoding from unknown payloads: an array is
 * assumed to be messages, `{ messages: [...] }` unwraps, a string is raw
 * prompt/completion.
 */
export const decodeMessagesPayload = (payload: unknown): unknown => {
  if (isUnknownArray(payload)) {
    return payload;
  }
  const payloadMessages = isRecord(payload) ? payload.messages : undefined;
  if (isUnknownArray(payloadMessages)) {
    return payloadMessages;
  }
  return payload;
};

/**
 * Unwraps messages that are wrapped in an extra `{ message: {...} }` object.
 * Some telemetry formats wrap each message in an additional "message" property.
 */
const unwrapWrappedMessages = (messages: unknown[]): unknown[] => {
  return messages.map((msg) => {
    const wrapped = isRecord(msg) && isRecord(msg.message) && Object.keys(msg).length === 1;
    if (wrapped) {
      return msg.message;
    }
    return msg;
  });
};

/**
 * Normalizes various input formats to a messages array.
 */
export const normalizeToMessages = (
  raw: unknown,
  defaultRole: "user" | "assistant" = "user",
): unknown[] | null => {
  if (typeof raw === "string") {
    return [{ role: defaultRole, content: raw }];
  }
  if (isUnknownArray(raw)) {
    return unwrapWrappedMessages(raw);
  }
  const rawMessages = isRecord(raw) ? raw.messages : undefined;
  if (isUnknownArray(rawMessages)) {
    return unwrapWrappedMessages(rawMessages);
  }
  return [{ role: defaultRole, content: raw }];
};

/**
 * Checks if a value is a non-array object whose keys are all non-negative
 * integer strings — arises when `safeUnflatten` reconstructs flattened OTEL
 * paths like `gen_ai.prompt.0.content.0.text` into keys, not array indices.
 */
const isObjectWithNumericKeys = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return false;
  }
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every((k) => /^\d+$/.test(k));
};

/**
 * Converts an object with consecutive numeric keys into an array,
 * preserving index order.
 */
const numericKeysToArray = (obj: Record<string, unknown>): unknown[] => {
  const entries = Object.entries(obj).toSorted(([a], [b]) => Number(a) - Number(b));
  return entries.map(([, v]) => v);
};

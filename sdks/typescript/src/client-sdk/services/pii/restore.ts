/**
 * Client-side restore of numbered PII placeholders.
 *
 * Redaction runs on the platform. Restoring is plain text work done here:
 * every placeholder the mapping knows is swapped back for its value, and
 * placeholders it does not know are left as they are.
 */

export type PiiMapping = Readonly<Record<string, string>>;

/** A numbered placeholder such as `[NAME_1]` or `[EMAIL_2]`. */
export const PLACEHOLDER_PATTERN = /\[[A-Z][A-Z0-9_]*_[1-9][0-9]*\]/g;

/**
 * A placeholder, or one the platform escaped because the input already held
 * it as text (`[NAME_1_LITERAL]`). Restoring takes one `_LITERAL` off, so the
 * text comes back as it was typed and never turns into a mapped value.
 */
const RESTORABLE = /\[([A-Z][A-Z0-9_]*_[1-9][0-9]*)((?:_LITERAL)*)\]/g;
const LITERAL = "_LITERAL";

const PARTIAL_PLACEHOLDER = /^\[(?:[A-Z][A-Z_0-9]*)?$/;
const MAX_PLACEHOLDER_LENGTH = 64;

/** Put the real values back into plain text. */
export const restoreText = (text: string, mapping: PiiMapping): string => {
  if (!text.includes("[")) return text;
  return text.replace(RESTORABLE, (placeholder: string, body: string, escaped: string) => {
    if (escaped) return `[${body}${escaped.slice(LITERAL.length)}]`;
    return Object.prototype.hasOwnProperty.call(mapping, placeholder)
      ? mapping[placeholder]!
      : placeholder;
  });
};

/**
 * Put the real values back into JSON text, such as tool call arguments.
 * Values are escaped for a JSON string, so a value holding a quote keeps the
 * JSON valid. Safe on a partial chunk of JSON from a stream.
 */
export const restoreJsonText = (text: string, mapping: PiiMapping): string => {
  if (!text.includes("[")) return text;
  return text.replace(RESTORABLE, (placeholder: string, body: string, escaped: string) => {
    if (escaped) return `[${body}${escaped.slice(LITERAL.length)}]`;
    if (!Object.prototype.hasOwnProperty.call(mapping, placeholder)) return placeholder;
    return JSON.stringify(mapping[placeholder]).slice(1, -1);
  });
};

const looksLikeJson = (text: string): boolean => {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
};

/**
 * Restore placeholders in text or in any structure: strings as text, JSON
 * strings keeping valid JSON, objects (keys included) and arrays down to the
 * leaves. The input is never modified. The mapping holds text only, so a
 * number the platform redacted comes back as a string (`"phone": "5551234"`).
 */
export const restore = <T>(value: T, mapping: PiiMapping): T => {
  if (typeof value === "string") {
    return (
      looksLikeJson(value) ? restoreJsonText(value, mapping) : restoreText(value, mapping)
    ) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => restore(item, mapping)) as T;
  }
  if (value !== null && typeof value === "object" && isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [restoreText(key, mapping), restore(item, mapping)]),
    ) as T;
  }
  return value;
};

const isPlainObject = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Restores placeholders in a stream of text chunks. Text from an unclosed `[`
 * is held back until the `]` arrives or it can no longer be a placeholder, so
 * a placeholder is never emitted half restored. Call `flush()` at the end.
 */
export class StreamRestorer {
  private pending = "";

  constructor(
    private readonly mapping: PiiMapping,
    private readonly options: { json?: boolean } = {},
  ) {}

  private restore(text: string): string {
    return this.options.json
      ? restoreJsonText(text, this.mapping)
      : restoreText(text, this.mapping);
  }

  /** Add a chunk and answer the text that is safe to emit now. */
  push(chunk: string): string {
    let text = this.pending + chunk;
    this.pending = "";
    const start = text.lastIndexOf("[");
    if (start !== -1) {
      const tail = text.slice(start);
      if (tail.length < MAX_PLACEHOLDER_LENGTH && PARTIAL_PLACEHOLDER.test(tail)) {
        this.pending = tail;
        text = text.slice(0, start);
      }
    }
    return this.restore(text);
  }

  /** Emit whatever is still held back. */
  flush(): string {
    const text = this.pending;
    this.pending = "";
    return this.restore(text);
  }
}

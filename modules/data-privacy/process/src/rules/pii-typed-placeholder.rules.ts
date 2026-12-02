/**
 * Text a person typed that already looks like a placeholder (`[NAME_1]`) is escaped to
 * `[NAME_1_LITERAL]`, so a restore can never swap it for a real value from the mapping.
 * Restoring takes one `_LITERAL` off again. Spec: modules/data-privacy/specs/pii-typed-placeholders.feature
 */
import { randomBytes } from "node:crypto";

/** The suffix that marks a placeholder-looking text as typed, not issued. */
export const TYPED_PLACEHOLDER_SUFFIX = "_LITERAL";

/** A placeholder shape, with any `_LITERAL` already added: group 1 is the placeholder body. */
const TYPED_PLACEHOLDER = /\[([A-Z][A-Z0-9_]*_[1-9][0-9]*)((?:_LITERAL)*)\]/g;

/** The text with every placeholder-looking span given one more `_LITERAL`. */
export function escapeTypedPlaceholders(text: string): string {
  if (!text.includes("[")) return text;
  return text.replace(
    TYPED_PLACEHOLDER,
    (_match, body: string, suffixes: string) => `[${body}${suffixes}${TYPED_PLACEHOLDER_SUFFIX}]`,
  );
}

/** The inverse of {@link escapeTypedPlaceholders}: one `_LITERAL` off each escaped span. */
export function unescapeTypedPlaceholders(text: string): string {
  if (!text.includes(TYPED_PLACEHOLDER_SUFFIX)) return text;
  return text.replace(TYPED_PLACEHOLDER, (match, body: string, suffixes: string) =>
    suffixes ? `[${body}${suffixes.slice(TYPED_PLACEHOLDER_SUFFIX.length)}]` : match,
  );
}

/**
 * The restore the SDK helpers implement, in one pass: a placeholder of the mapping becomes its
 * value, an escaped one loses one `_LITERAL`, and anything else is left as it is.
 */
export function restorePlaceholders({
  text,
  mapping,
}: {
  text: string;
  mapping: Readonly<Record<string, string>>;
}): string {
  if (!text.includes("[")) return text;
  return text.replace(TYPED_PLACEHOLDER, (match, body: string, suffixes: string) => {
    if (suffixes) return `[${body}${suffixes.slice(TYPED_PLACEHOLDER_SUFFIX.length)}]`;
    return Object.hasOwn(mapping, match) ? (mapping[match] ?? match) : match;
  });
}

/** The mapping id the caller sent, or a new one: `pii_map_` and 24 random URL-safe characters. */
export function mappingIdFor({ sent }: { sent: string | undefined }): string {
  if (sent) return sent;
  return `pii_map_${randomBytes(18).toString("base64url")}`;
}

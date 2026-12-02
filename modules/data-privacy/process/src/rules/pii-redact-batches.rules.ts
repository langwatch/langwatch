/**
 * Strings cut at the safest boundary into pieces of at most 8,000 characters (LangWatch's cap per
 * model call) and packed into batches; findings go back at each piece's offset.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";

import { isPythonSpace } from "./python-whitespace.rules.ts";

/**
 * Whether the model would read nothing in `text`: it strips Python whitespace, which counts
 * characters JavaScript's `trim` keeps (U+001C to U+001F, U+0085), and answers such text skipped.
 */
function isPythonBlank(text: string): boolean {
  for (const char of text) if (!isPythonSpace(char)) return false;
  return true;
}

/** A piece of one string: which string, where the piece starts in it, and its text. */
export type PiiRedactPiece = Readonly<{ slot: number; offset: number; text: string }>;

/** How far back from the limit a cut looks for a boundary, so a value stays whole. */
const CUT_LOOKBACK = 1_000;

/**
 * Boundaries a cut prefers, safest first: a blank line, a line break, the end of a sentence, any
 * whitespace, then JSON punctuation for compact tool arguments (never `.`, `@` or `-`, which sit
 * inside emails and names). Each matches the characters a cut may follow.
 */
const BOUNDARIES: readonly RegExp[] = [/\n\s*\n$/, /\n$/, /[.!?]\s$/, /\s$/, /[",;{}[\]]$/];

/**
 * Where to cut `text` at or before `limit`: after the safest boundary within the look-back, never
 * between the halves of a surrogate pair.
 */
function cutAt(text: string, limit: number): number {
  const floor = Math.max(1, limit - CUT_LOOKBACK);
  for (const boundary of BOUNDARIES) {
    for (let at = limit; at >= floor; at--) {
      const tail = text.slice(Math.max(0, at - 3), at);
      if (boundary.test(tail)) return at;
    }
  }
  const code = text.charCodeAt(limit - 1);
  return code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
}

export function piecesOf({
  texts,
  limit = PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
}: {
  texts: readonly string[];
  limit?: number;
}): PiiRedactPiece[] {
  const pieces: PiiRedactPiece[] = [];
  texts.forEach((text, slot) => {
    let offset = 0;
    while (offset < text.length) {
      const rest = text.slice(offset);
      const length = rest.length <= limit ? rest.length : cutAt(rest, limit);
      const piece = rest.slice(0, length);
      if (!isPythonBlank(piece)) pieces.push({ slot, offset, text: piece });
      offset += length;
    }
  });
  return pieces;
}

/** The pieces in order, packed into batches of at most `limit` characters each. */
export function batchesOf({
  pieces,
  limit = PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
}: {
  pieces: readonly PiiRedactPiece[];
  limit?: number;
}): PiiRedactPiece[][] {
  const batches: PiiRedactPiece[][] = [];
  let current: PiiRedactPiece[] = [];
  let size = 0;
  for (const piece of pieces) {
    if (current.length > 0 && size + piece.text.length > limit) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(piece);
    size += piece.text.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Whether a string holds half of a UTF-16 surrogate pair. */
export function hasLoneSurrogate(text: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

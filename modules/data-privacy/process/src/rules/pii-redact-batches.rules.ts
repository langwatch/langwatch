/**
 * How the redact API sends its strings to the model: each cut into pieces of at most one batch,
 * at whitespace where it can be, and the pieces packed into batches the model answers in one call.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";

/** A piece of one string: which string, where the piece starts in it, and its text. */
export type PiiRedactPiece = Readonly<{ slot: number; offset: number; text: string }>;

/** Within this many characters of the limit a cut looks back for whitespace, so a value stays whole. */
const CUT_LOOKBACK = 1_000;

/** Where to cut `text` at or before `limit`: after the last whitespace close to it, never mid pair. */
function cutAt(text: string, limit: number): number {
  for (let at = limit; at > limit - CUT_LOOKBACK && at > 0; at--) {
    if (/\s/.test(text[at - 1] ?? "")) return at;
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
      if (piece.trim().length > 0) pieces.push({ slot, offset, text: piece });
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

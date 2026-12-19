/**
 * A Strict batch's listed field values read by the model as one text (ADR-207 decision 17): each
 * value on a line of its own after its key, and the one answer cut back to each value.
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import { codeUnitToCodepointConverter, presidioFindingsSchema } from "./pii-analysis.rules.ts";
import { trimmedRange } from "./pii-line-layout.rules.ts";
import {
  type PieceAnswer,
  PII_REDACTION_MODEL_PIECE_CHARACTERS,
  piecePlacementOf,
  pieceTextOf,
  rebuiltModelMask,
  type SplitPiece,
  type Unplaceable,
} from "./pii-redaction-split.rules.ts";

/** Most characters of one packed text: a split piece's, so a pack runs as one short call does. */
export const PII_FIELD_PACK_CHARACTERS = PII_REDACTION_MODEL_PIECE_CHARACTERS;

/** One value in a packed text: its piece, what the model reads of it, and where that starts. */
type PackedPart = Readonly<{ piece: SplitPiece; content: string; offset: number }>;

/** A text the model reads: a piece as before, or listed values packed one per line. */
export type ModelText =
  | Readonly<{ kind: "alone"; piece: SplitPiece }>
  | Readonly<{ kind: "packed"; text: string; parts: readonly PackedPart[] }>;

/** The model's answer for one of its texts. */
type ModelTextAnswer = Readonly<{ piece: ModelText; findings: unknown; anonymized: unknown }>;

/**
 * The texts the model reads for `pieces`: a listed field's value packed beside the others, as
 * `key: value` lines, first fit; any other piece alone, as before. A value the model would
 * reshape (JSON it unfolds) or a pack it would read as JSON stays alone.
 */
export function modelTextsOf({
  texts,
  pieces,
  fields,
}: {
  texts: readonly string[];
  pieces: readonly SplitPiece[];
  fields?: readonly (string | undefined)[] | undefined;
}): ModelText[] {
  const alone: ModelText[] = [];
  const packs: { lines: string[]; parts: PackedPart[]; size: number }[] = [];
  for (const piece of pieces) {
    const field = fields?.[piece.text];
    const content = contentOf({ texts, piece });
    const line = `${field}: ${content}`;
    if (field === undefined || !isPackable({ content, line })) {
      alone.push({ kind: "alone", piece });
      continue;
    }
    const room = packs.find((pack) => pack.size + 1 + line.length <= PII_FIELD_PACK_CHARACTERS);
    const pack = room ?? { lines: [], parts: [], size: -1 };
    if (!room) packs.push(pack);
    const offset = pack.size + 1 + line.length - content.length;
    pack.parts.push({ piece, content, offset });
    pack.lines.push(line);
    pack.size += 1 + line.length;
  }
  const packed = packs.flatMap((pack): ModelText[] => {
    const text = pack.lines.join("\n");
    if (piecePlacementOf(text) === "placeable")
      return [{ kind: "packed", text, parts: pack.parts }];
    return pack.parts.map(({ piece }) => ({ kind: "alone", piece }));
  });
  return [...alone, ...packed];
}

/** What the model would read of a piece sent alone: a whole text trimmed, a run as it is. */
function contentOf({ texts, piece }: { texts: readonly string[]; piece: SplitPiece }): string {
  const text = pieceTextOf({ texts, piece });
  if (!piece.whole) return text;
  const { start, end } = trimmedRange({ text, start: 0, end: text.length });
  return text.slice(start, end);
}

function isPackable({ content, line }: { content: string; line: string }): boolean {
  return (
    content.length > 0 &&
    line.length <= PII_FIELD_PACK_CHARACTERS &&
    piecePlacementOf(content) === "placeable"
  );
}

/** The text the model is sent for one of its texts. */
export function modelTextOf({
  texts,
  modelText,
}: {
  texts: readonly string[];
  modelText: ModelText;
}): string {
  return modelText.kind === "alone"
    ? pieceTextOf({ texts, piece: modelText.piece })
    : modelText.text;
}

/**
 * Each piece's answer as if it had been sent alone: a packed text's findings cut to each value
 * (one across two lines covers both), in the value's code points, with the masked value they
 * rebuild. A packed answer whose findings do not rebuild the model's own masked text is refused.
 */
export function pieceAnswersOf({
  answers,
}: {
  answers: readonly ModelTextAnswer[];
}): PieceAnswer[] | Unplaceable {
  const pieces: PieceAnswer[] = [];
  for (const answer of answers) {
    const modelText = answer.piece;
    if (modelText.kind === "alone") {
      pieces.push({ ...answer, piece: modelText.piece });
      continue;
    }
    const parsed = presidioFindingsSchema.safeParse(answer.findings);
    if (!parsed.success) return { unplaceable: "schema" };
    const rebuilt = rebuiltModelMask({ text: modelText.text, findings: parsed.data });
    if (rebuilt.kind !== "rebuilt") return { unplaceable: "offsets" };
    if (rebuilt.masked !== answer.anonymized) return { unplaceable: "rebuild" };
    for (const part of modelText.parts) {
      const unpacked = partAnswerOf({ part, findings: rebuilt.findings });
      if ("unplaceable" in unpacked) return unpacked;
      pieces.push(unpacked);
    }
  }
  return pieces;
}

/** One value's answer from its packed text's findings, in that text's UTF-16 offsets. */
function partAnswerOf({
  part,
  findings,
}: {
  part: PackedPart;
  findings: readonly Readonly<{ entity_type: string; start: number; end: number; score: number }>[];
}): PieceAnswer | Unplaceable {
  const end = part.offset + part.content.length;
  const toCodePoint = codeUnitToCodepointConverter(part.content);
  const own = findings
    .filter((finding) => finding.start < end && finding.end > part.offset)
    .map((finding) => ({
      ...finding,
      start: toCodePoint(Math.max(finding.start, part.offset) - part.offset),
      end: toCodePoint(Math.min(finding.end, end) - part.offset),
    }));
  const masked = rebuiltModelMask({ text: part.content, findings: own });
  if (masked.kind !== "rebuilt") return { unplaceable: "offsets" };
  return { piece: part.piece, findings: own, anonymized: masked.masked };
}

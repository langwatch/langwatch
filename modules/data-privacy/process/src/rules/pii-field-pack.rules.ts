/**
 * A Strict batch's short values read by the model as one text (ADR-207 decisions 18 and 19): a
 * listed one after its key, any other bare, and the one answer cut back to each value.
 * Specs: modules/data-privacy/specs/pii-model-field-scope.feature, pii-loose-text-pack.feature
 */
import { z } from "zod";

import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import {
  codeUnitToCodepointConverter,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import { trimmedRange } from "./pii-line-layout.rules.ts";
import { isUncasedName, searchedNamesOf } from "./pii-name-rule.rules.ts";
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

/** Most characters of values with no field in one text: past this the model loses more of them. */
export const PII_LOOSE_PACK_CHARACTERS = 1_000;

/** What stands between two values, so the model does not read unrelated ones as one sentence. */
const LISTED_SEPARATOR = "\n";
const LOOSE_SEPARATOR = "\n---\n";

/** A letter joined by a hyphen or apostrophe to the word that starts, or ends, here. */
const JOINED_BEFORE = /\p{L}[-'\u2010\u2011\u2019]$/u;
const JOINED_AFTER = /^[-'\u2010\u2011\u2019]\p{L}/u;

/** One value in a packed text: its piece, what the model reads of it, and where that starts. */
type PackedPart = Readonly<{ piece: SplitPiece; content: string; offset: number }>;

/** A text the model reads: a piece as before, or values packed on lines of their own. */
export type ModelText =
  | Readonly<{ kind: "alone"; piece: SplitPiece }>
  | Readonly<{
      kind: "packed";
      text: string;
      parts: readonly PackedPart[];
      /** Whether the parts are unrelated texts, so a name of one says nothing about another. */
      loose: boolean;
    }>;

/** A packed text being filled. */
type Pack = { lines: string[]; parts: PackedPart[]; size: number; loose: boolean };

/** Which of the model's rules made a finding, as its answer names it. */
const findingSourcesSchema = z.array(
  z.object({ recognition_metadata: z.object({ source: z.string() }).optional().catch(undefined) }),
);

/** The model's rule that repeats a found name wherever its words stand in the text. */
const NAME_RULE_SOURCE = "name_rule";

/** The model's answer for one of its texts. */
type ModelTextAnswer = Readonly<{ piece: ModelText; findings: unknown; anonymized: unknown }>;

/**
 * The texts the model reads for `pieces`, packed first fit: listed values as `key: value` lines,
 * others bare in packs of their own. A value the model would reshape (JSON it unfolds), a pack it
 * would read as JSON and a bare value with none beside it go alone.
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
  const packs: Pack[] = [];
  for (const piece of pieces) {
    const packed = addToPacks({
      packs,
      piece,
      content: contentOf({ texts, piece }),
      field: fields?.[piece.text],
    });
    if (!packed) alone.push({ kind: "alone", piece });
  }
  const packed = packs.flatMap((pack): ModelText[] => {
    const { lines, parts, loose } = pack;
    const text = lines.join(loose ? LOOSE_SEPARATOR : LISTED_SEPARATOR);
    const isPacked = !loose || parts.length > 1;
    if (isPacked && piecePlacementOf(text) === "placeable")
      return [{ kind: "packed", text, parts, loose }];
    return parts.map(({ piece }) => ({ kind: "alone", piece }));
  });
  return [...alone, ...packed];
}

/** Adds a value to the first of `packs` with room, or to a new one; false when it goes alone. */
function addToPacks({
  packs,
  piece,
  content,
  field,
}: {
  packs: Pack[];
  piece: SplitPiece;
  content: string;
  field: string | undefined;
}): boolean {
  const loose = field === undefined;
  const line = loose ? content : `${field}: ${content}`;
  const limit = loose ? PII_LOOSE_PACK_CHARACTERS : PII_FIELD_PACK_CHARACTERS;
  if (!isPackable({ content, line, limit })) return false;
  const gap = (loose ? LOOSE_SEPARATOR : LISTED_SEPARATOR).length;
  const room = packs.find((pack) => pack.loose === loose && pack.size + gap + line.length <= limit);
  const pack = room ?? { lines: [], parts: [], size: -gap, loose };
  if (!room) packs.push(pack);
  const offset = pack.size + gap + line.length - content.length;
  pack.parts.push({ piece, content, offset });
  pack.lines.push(line);
  pack.size += gap + line.length;
  return true;
}

/** What the model would read of a piece sent alone: a whole text trimmed, a run as it is. */
function contentOf({ texts, piece }: { texts: readonly string[]; piece: SplitPiece }): string {
  const text = pieceTextOf({ texts, piece });
  if (!piece.whole) return text;
  const { start, end } = trimmedRange({ text, start: 0, end: text.length });
  return text.slice(start, end);
}

function isPackable({
  content,
  line,
  limit,
}: {
  content: string;
  line: string;
  limit: number;
}): boolean {
  return content.length > 0 && line.length <= limit && piecePlacementOf(content) === "placeable";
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
 * (one across two values covers both), in the value's code points, with the masked value they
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
    const unpacked = unpackedAnswersOf({ modelText, answer });
    if ("unplaceable" in unpacked) return unpacked;
    pieces.push(...unpacked);
  }
  return pieces;
}

/** One packed text's answer cut to each of its values. */
function unpackedAnswersOf({
  modelText: { text, parts, loose },
  answer,
}: {
  modelText: Extract<ModelText, { kind: "packed" }>;
  answer: ModelTextAnswer;
}): PieceAnswer[] | Unplaceable {
  const parsed = presidioFindingsSchema.safeParse(answer.findings);
  if (!parsed.success) return { unplaceable: "schema" };
  const rebuilt = rebuiltModelMask({ text, findings: parsed.data });
  if (rebuilt.kind !== "rebuilt") return { unplaceable: "offsets" };
  if (rebuilt.masked !== answer.anonymized) return { unplaceable: "rebuild" };
  const copied = loose ? copiedNamesOf(answer.findings) : [];
  const found = namesByPart({ text, parts, findings: rebuilt.findings, copied });
  const pieces: PieceAnswer[] = [];
  for (const [at, part] of parts.entries()) {
    const findings = found[at]?.filter((name) => !isOnlyOthersName({ name, at, found })) ?? [];
    const unpacked = partAnswerOf({ part, findings: findings.map(({ finding }) => finding) });
    if ("unplaceable" in unpacked) return unpacked;
    pieces.push(unpacked);
  }
  return pieces;
}

/** Per finding of an answer, whether the model's name rule made it. */
function copiedNamesOf(findings: unknown): boolean[] {
  const sources = findingSourcesSchema.safeParse(findings);
  if (!sources.success) return [];
  return sources.data.map((found) => found.recognition_metadata?.source === NAME_RULE_SOURCE);
}

/**
 * A finding in one packed value, the names searched for it there, and whether it may be only a
 * repeat of one found elsewhere. "Moreau, Lucie" may not: it stands in place of the found "Lucie".
 */
type FoundInPart = Readonly<{ finding: PresidioFinding; names: string[]; isRepeat: boolean }>;

/**
 * Whether a copied name can hide no smaller name the model found in its place: one cased word,
 * neither joined ("Jones" in "Smith-Jones") nor written in a script without letter case.
 */
function isPlainWord({
  view,
  finding: { start, end },
  found,
}: {
  view: string;
  finding: PresidioFinding;
  found: string;
}): boolean {
  return (
    !/\p{P}/u.test(found) &&
    !JOINED_BEFORE.test(view.slice(Math.max(0, start - 3), start)) &&
    !JOINED_AFTER.test(view.slice(end, end + 3)) &&
    !isUncasedName(found)
  );
}

/** Per value of a pack, the findings that touch it. */
function namesByPart({
  text,
  parts,
  findings,
  copied,
}: {
  text: string;
  parts: readonly PackedPart[];
  findings: readonly PresidioFinding[];
  copied: readonly boolean[];
}): FoundInPart[][] {
  // The names as the model reads them: an escaped line break before one is no part of it.
  const view = readEscapedLineBreaks(text);
  return parts.map(({ offset, content }) => {
    const end = offset + content.length;
    return findings
      .map((finding, at) => {
        const found = view.slice(Math.max(finding.start, offset), Math.min(finding.end, end));
        const isRepeat = copied[at] === true && isPlainWord({ view, finding, found });
        return { finding, names: searchedNamesOf(found), isRepeat };
      })
      .filter(({ finding }) => finding.start < end && finding.end > offset);
  });
}

/**
 * Whether a repeated name came into the value from another one ("Grace period" beside "Grace
 * Hopper"): each of its words was found there, none here. Sent alone, the value would not have it.
 */
function isOnlyOthersName({
  name: { names, isRepeat },
  at,
  found,
}: {
  name: FoundInPart;
  at: number;
  found: readonly FoundInPart[][];
}): boolean {
  if (!isRepeat || names.length === 0) return false;
  const isFoundIn = (part: readonly FoundInPart[], word: string) =>
    part.some((other) => !other.isRepeat && other.names.includes(word));
  return names.every(
    (word) =>
      !isFoundIn(found[at] ?? [], word) &&
      found.some((part, index) => index !== at && isFoundIn(part, word)),
  );
}

/** One value's answer from its packed text's findings, in that text's UTF-16 offsets. */
function partAnswerOf({
  part,
  findings,
}: {
  part: PackedPart;
  findings: readonly PresidioFinding[];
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

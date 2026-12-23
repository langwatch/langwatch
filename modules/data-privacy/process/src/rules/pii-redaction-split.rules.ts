import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";

import {
  clearingOfAnswer,
  isPronounName,
  codepointToCodeUnitConverter,
  codeUnitToCodepointConverter,
  mergeOverlapping,
  NAME_AND_PLACE_ENTITIES,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import { withNamesAcrossPieces } from "./pii-names-across-pieces.rules.ts";
import { batchCharactersOf } from "./pii-redaction-model.rules.ts";
import { withWholeSurnames } from "./pii-surname-first.rules.ts";
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** Most characters one split call carries (ADR-207 decision 3). */
export const PII_REDACTION_MODEL_PIECE_CHARACTERS = 4_000;

/** Most characters one call of an evaluator check carries: longer, and its caller waits more. */
export const PII_EVALUATION_PIECE_CHARACTERS = 1_000;

/** How a text is cut into pieces. */
type PieceSize = Readonly<{
  /** The most characters of a piece; a cut at whitespace leaves at least half of them. */
  characters: number;
  /** Characters a piece repeats after a cut at whitespace, so a name across it is seen whole. */
  overlap: number;
  /** How far before a cut at whitespace the next piece may start, to start on a whole word. */
  lookBack: number;
  /**
   * Characters repeated at a cut inside a run with no whitespace (ADR-207 v15); none for an
   * evaluator check, whose caller waits on every extra call and stores nothing.
   */
  longRunRepeat?: number;
}>;

/** Pieces of 4,000: an evaluator check's where its model takes one call at a time. */
const SERIAL_CHECK_PIECES: PieceSize = {
  characters: PII_REDACTION_MODEL_PIECE_CHARACTERS,
  overlap: 200,
  lookBack: 1_000,
};

/** A redaction span's pieces (ADR-207 decision 3): a check's, repeating 500 at a hard cut. */
export const SPAN_PIECES: PieceSize = { ...SERIAL_CHECK_PIECES, longRunRepeat: 500 };

/** An evaluator check's pieces (ADR-213 decision 4). */
const CHECK_PIECES: PieceSize = {
  characters: PII_EVALUATION_PIECE_CHARACTERS,
  overlap: 200,
  lookBack: 500,
};

/**
 * A slice of one text, `[start, end)` in UTF-16; `whole` when it is the entire text, `lines` when
 * it is a run of whole lines (ADR-207 decision 16), packed beside others as a whole text is.
 */
export type SplitPiece = Readonly<{
  text: number;
  start: number;
  end: number;
  whole: boolean;
  lines?: true;
}>;

/**
 * One split call to the model: one or more pieces, at most one piece's characters in all, but for a
 * whole text of 4,001 to 8,000 characters alone in its call (ADR-207 v12).
 */
export type SplitCall = Readonly<{ pieces: readonly SplitPiece[] }>;

/** How an evaluator text reaches the model. */
type EvaluationPlan =
  | Readonly<{ kind: "single" }>
  | Readonly<{ kind: "split"; calls: readonly SplitCall[] }>;

/** The model's answer for one piece, as its Presidio route returns it. */
export type PieceAnswer = Readonly<{ piece: SplitPiece; findings: unknown; anonymized: unknown }>;

/** Whether a batch goes to Presidio for its length: only where it may not split (decision 2). */
export function isTooLongForModel({
  characters,
  splitting,
}: {
  characters: number;
  splitting: boolean;
}): boolean {
  return !splitting && characters > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS;
}

/** A text's pieces, read as a whole: whole up to 8,000 characters, else cut (v12). */
export function textPiecesOf({ text, index }: { text: string; index: number }): SplitPiece[] {
  return text.length <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS
    ? [{ text: index, start: 0, end: text.length, whole: true }]
    : cutText({ text, index, size: SPAN_PIECES });
}

/**
 * The plan for one evaluator text (ADR-213 decision 4), whatever its length: one call, or pieces.
 * `splitting`: the pieces run at once, so they are small and a caller waits about as long as for
 * one. Else they run one after another, where small ones would only add up.
 */
export function planEvaluationText({
  text,
  splitting,
}: {
  text: string;
  splitting: boolean;
}): EvaluationPlan {
  const size = splitting ? CHECK_PIECES : SERIAL_CHECK_PIECES;
  const oneCall = splitting
    ? PII_EVALUATION_PIECE_CHARACTERS
    : PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS;
  if (batchCharactersOf([text]) <= oneCall) return { kind: "single" };
  const pieces = cutText({ text, index: 0, size });
  return { kind: "split", calls: pieces.map((piece) => ({ pieces: [piece] })) };
}

/**
 * A long text, or its `[from, to)`, cut at whitespace, its pieces overlapping by `overlap` or more
 * (a span's by `longRunRepeat` at a cut inside a run), but for a long run of spaces; none starts
 * or ends on a character the model trims (ADR-207 decision 3).
 */
export function cutText({
  text,
  index,
  size,
  from = 0,
  to = text.length,
}: {
  text: string;
  index: number;
  size: PieceSize;
  from?: number;
  to?: number;
}): SplitPiece[] {
  const pieces: SplitPiece[] = [];
  let start = skipSpaces({ text, from });
  let end = to;
  while (end > start && isPythonSpace(text[end - 1])) end--;
  const last = end;
  let measuredFrom = start;
  while (start < last) {
    if (last - start <= size.characters) {
      pieces.push({ text: index, start, end: last, whole: false });
      break;
    }
    end = cutBefore({ text, start, measuredFrom, size });
    pieces.push({ text: index, start, end, whole: false });
    const overlapping = nextStart({ text, start, end, size });
    start = startAfterCut({ text, start, end, last, overlapping, size });
    measuredFrom = overlapping;
  }
  return pieces;
}

/** Where the piece from `start` ends, `last` being where the text's last piece ends. */
function pieceEndFrom({
  text,
  start,
  last,
  measuredFrom,
  size,
}: {
  text: string;
  start: number;
  last: number;
  measuredFrom: number;
  size: PieceSize;
}): number {
  return last - start <= size.characters ? last : cutBefore({ text, start, measuredFrom, size });
}

/** How many characters past a refused start the next piece may start instead (ADR-207 v15). */
const NUDGES = 8;

/**
 * Where the piece after [start, end) starts, for a span: at a hard cut, the later of the run's
 * start and `longRunRepeat` back, else `overlapping` (`nextStart`); or up to `NUDGES` past that,
 * the first whose piece is placeable; else `overlapping`, a defensive guard (ADR-207 v15).
 */
function startAfterCut({
  text,
  start,
  end,
  last,
  overlapping,
  size,
}: {
  text: string;
  start: number;
  end: number;
  last: number;
  overlapping: number;
  size: PieceSize;
}): number {
  const { longRunRepeat } = size;
  if (longRunRepeat === undefined) return overlapping;
  const isHardCut = end < text.length && !isPythonSpace(text[end]) && !isPythonSpace(text[end - 1]);
  const base = isHardCut
    ? runStartWithin({ text, end, floor: Math.max(start + 1, end - longRunRepeat) })
    : overlapping;
  // A piece from the base can be a whole JSON value the model would unfold (pre_json); a start a
  // few characters on is not, and still repeats all but those characters.
  const candidates = Array.from({ length: NUDGES + 1 }, (_, step) => base + step);
  const starts = candidates.filter(
    (from) =>
      from > start &&
      from < end &&
      (from <= overlapping || !isHardCut) &&
      !isPythonSpace(text[from]) &&
      offLowSurrogate({ text, at: from }) === from,
  );
  const measuredFrom = overlapping;
  return (
    starts.find((from) => isPlaceableFrom({ text, from, last, measuredFrom, size })) ?? overlapping
  );
}

/** Where the run holding the character before `end` starts, but not before `floor`. */
function runStartWithin({
  text,
  end,
  floor,
}: {
  text: string;
  end: number;
  floor: number;
}): number {
  let runStart = end;
  while (runStart > floor && !isPythonSpace(text[runStart - 1])) runStart--;
  return offLowSurrogate({ text, at: runStart });
}

/** Whether the piece that would start at `from` is one the model cannot reshape. */
function isPlaceableFrom({
  text,
  from,
  last,
  measuredFrom,
  size,
}: {
  text: string;
  from: number;
  last: number;
  measuredFrom: number;
  size: PieceSize;
}): boolean {
  const to = pieceEndFrom({ text, start: from, last, measuredFrom, size });
  return piecePlacementOf(text.slice(from, to)) === "placeable";
}

/**
 * Where the piece after [start, end) starts, past `start`: the word holding (or ending before) the
 * character `overlap` before `end`, else that character. Only within `lookBack` of `end`: a value
 * never spans 800 spaces (a span's) or 300 (a check's), so after such a run it starts past it.
 */
function nextStart({
  text,
  start,
  end,
  size,
}: {
  text: string;
  start: number;
  end: number;
  size: PieceSize;
}): number {
  const overlapAt = end - size.overlap;
  const floor = Math.max(start + 1, end - size.lookBack);
  if (overlapAt < floor) return skipSpaces({ text, from: end });
  let at = overlapAt;
  while (at > floor && isPythonSpace(text[at])) at--;
  if (isPythonSpace(text[at])) return skipSpaces({ text, from: overlapAt });
  let word = at;
  while (word > floor && !isPythonSpace(text[word - 1])) word--;
  if (isPythonSpace(text[word - 1])) return word;
  const code = text.charCodeAt(at);
  if (code < 0xdc00 || code > 0xdfff) return at;
  return at - 1 > start ? at - 1 : at + 1;
}

/**
 * Where a piece from `start` ends: before the last whitespace run within its size, unless that
 * leaves under half of it past `measuredFrom` (where the 200 overlap would have started it, so a
 * longer repeat cuts as before); then a hard cut at its size, which the next piece repeats.
 */
function cutBefore({
  text,
  start,
  measuredFrom,
  size,
}: {
  text: string;
  start: number;
  measuredFrom: number;
  size: PieceSize;
}): number {
  const limit = start + size.characters;
  let end = limit;
  while (end > start && !isPythonSpace(text[end])) end--;
  while (end > start && isPythonSpace(text[end - 1])) end--;
  if (end - measuredFrom >= size.characters / 2) return end;
  end = offLowSurrogate({ text, at: limit });
  while (end > start && isPythonSpace(text[end - 1])) end--;
  return end;
}

/** `at`, or one back when it would split a surrogate pair, so no piece holds half a character. */
function offLowSurrogate({ text, at }: { text: string; at: number }): number {
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
}

/** Whether the model would trim the whole text away, so there is nothing to send it. */
export function isBlankText(text: string): boolean {
  return skipSpaces({ text, from: 0 }) === text.length;
}

/** The first non-space at or after `from`, or `to` (the text's end by default) when none is. */
export function skipSpaces({
  text,
  from,
  to = text.length,
}: {
  text: string;
  from: number;
  to?: number;
}): number {
  let at = from;
  while (at < to && isPythonSpace(text[at])) at++;
  return at;
}

/**
 * A span's cut piece is a call of its own; whole texts and runs of lines share calls, first fit,
 * 4,000 at most. One over 4,000 (up to 8,000) fits beside nothing: a call of its own (v12).
 */
export function packCalls(pieces: readonly SplitPiece[]): SplitCall[] {
  const isPacked = (piece: SplitPiece) => piece.whole || piece.lines === true;
  const calls: SplitPiece[][] = pieces.filter((piece) => !isPacked(piece)).map((piece) => [piece]);
  const wholes: { pieces: SplitPiece[]; size: number }[] = [];
  for (const piece of pieces.filter(isPacked)) {
    const length = piece.end - piece.start;
    const room = wholes.find((call) => call.size + length <= PII_REDACTION_MODEL_PIECE_CHARACTERS);
    if (room) {
      room.pieces.push(piece);
      room.size += length;
    } else {
      wholes.push({ pieces: [piece], size: length });
    }
  }
  return [...calls, ...wholes.map((call) => call.pieces)].map((call) => ({ pieces: call }));
}

/** The text one piece sends: its slice of its batch text. */
export function pieceTextOf({
  texts,
  piece,
}: {
  texts: readonly string[];
  piece: SplitPiece;
}): string {
  return (texts[piece.text] ?? "").slice(piece.start, piece.end);
}

/**
 * Whether the model's offsets for this cut piece index its raw characters (decision 5): no
 * backslash it could unfold, as it only does for a piece that reads as JSON (`pre_json`),
 * nothing at either end it would trim (`pre_space`).
 */
export function piecePlacementOf(piece: string): "placeable" | "pre_json" | "pre_space" {
  if (piece.includes("\\") && mayReadAsJson(piece)) return "pre_json";
  const trimmed = piece.length === 0 || isPythonSpace(piece[0]) || isPythonSpace(piece.at(-1));
  return trimmed ? "pre_space" : "placeable";
}

/**
 * Whether the model could take the piece as JSON, its NaN and Infinity included. Errs towards
 * yes: a token inside a string is replaced too, and any failure but a syntax error counts.
 */
export function mayReadAsJson(piece: string): boolean {
  try {
    JSON.parse(piece.replace(/-?Infinity|NaN/g, "null"));
    return true;
  } catch (error) {
    return !(error instanceof SyntaxError);
  }
}

/**
 * Why a split span went to Presidio: a piece refused before the call (`pre_*`), findings that do
 * not parse, fall outside the piece or do not rebuild its masked text, or no masked text at all.
 */
export type UnplaceableDetail =
  | "pre_json"
  | "pre_space"
  | "schema"
  | "offsets"
  | "rebuild"
  | "no_masked";

/** A split span the answers cannot place, and why. */
export type Unplaceable = Readonly<{ unplaceable: UnplaceableDetail }>;

export type ClearedText = Readonly<{ text: string | null; findings: number }>;

/** A text sent whole keeps the model's own masked text, its name rule included (decision 4). */
export function clearWholeText({
  text,
  answer,
  spared,
}: {
  text: string;
  answer: PieceAnswer;
  spared: boolean;
}): ClearedText {
  const repaired = unfoldedWithoutPronouns({ text, answer });
  if (repaired.repaired && repaired.findings.length === 0) return { text: null, findings: 0 };
  const clearing = clearingOfAnswer({
    input: text,
    rawResponse: repaired.repaired
      ? { results: repaired.findings, anonymized: repaired.anonymized }
      : { results: answer.findings, anonymized: answer.anonymized },
    spareNamesAndPlaces: spared,
  });
  const parsed = presidioFindingsSchema.safeParse(
    repaired.repaired ? repaired.findings : answer.findings,
  );
  const found = parsed.success ? parsed.data : [];
  return {
    text: clearing.kind === "redacted" ? clearing.text : null,
    findings: mergeOverlapping(spared ? withoutNamesAndPlaces(found) : found).length,
  };
}

/** The model unfolds only `\n`, `\t` and `\r` (ADR-207), and folds them back in its masked text. */
const UNFOLDED: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r" };

/** `text` unfolded, and for each of its UTF-16 offsets the offset it came from in `text`. */
function unfoldedWithOffsets(text: string): { unfolded: string; origin: number[] } {
  const origin: number[] = [];
  let unfolded = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at] ?? "";
    const next = at + 1 < text.length ? UNFOLDED[text[at + 1] ?? ""] : undefined;
    origin.push(at);
    if (char === "\\" && next !== undefined) {
      unfolded += next;
      at++;
    } else unfolded += char;
  }
  origin.push(text.length);
  return { unfolded, origin };
}

type UnfoldedAnswer =
  | Readonly<{ repaired: false }>
  | Readonly<{ repaired: true; findings: PresidioFinding[]; anonymized: string }>;

/**
 * For a text with escapes the model unfolds, its findings less any pronoun, placed back on the
 * text, and the masked text built from them. Not repaired when they do not rebuild the model's
 * mask of the unfolded text.
 */
function unfoldedWithoutPronouns({
  text,
  answer,
}: {
  text: string;
  answer: Readonly<{ findings: unknown; anonymized: unknown }>;
}): UnfoldedAnswer {
  const parsed = presidioFindingsSchema.safeParse(answer.findings);
  if (!text.includes("\\") || typeof answer.anonymized !== "string" || !parsed.success) {
    return { repaired: false };
  }
  const { unfolded, origin } = unfoldedWithOffsets(text);
  const modelMask = unfoldedWithOffsets(answer.anonymized).unfolded;
  const leading = unfolded.length - unfolded.trimStart().length;
  for (const [candidate, shift] of [
    [unfolded, 0],
    [unfolded.trim(), leading],
  ] as const) {
    const rebuilt = rebuiltModelMask({ text: candidate, findings: parsed.data });
    if (rebuilt.kind !== "rebuilt" || rebuilt.masked !== modelMask) continue;
    const kept = rebuilt.findings.filter(
      (finding) =>
        finding.entity_type !== "PERSON" ||
        !isPronounName(candidate.slice(finding.start, finding.end)),
    );
    if (kept.length === rebuilt.findings.length) return { repaired: false };
    const onText = kept.map((finding) => ({
      ...finding,
      start: origin[finding.start + shift] ?? text.length,
      end: origin[finding.end + shift] ?? text.length,
    }));
    const toCodePoint = codeUnitToCodepointConverter(text);
    return {
      repaired: true,
      findings: onText.map((finding) => ({
        ...finding,
        start: toCodePoint(finding.start),
        end: toCodePoint(finding.end),
      })),
      anonymized: masked({ text, findings: onText, marker: (entity) => `<${entity}>` }),
    };
  }
  return { repaired: false };
}

export function withoutNamesAndPlaces(findings: readonly PresidioFinding[]): PresidioFinding[] {
  return findings.filter((finding) => !NAME_AND_PLACE_ENTITIES.has(finding.entity_type));
}

/** An evaluator text's findings in its code points, and its masked text where there is one. */
type EvaluationAnswer = Readonly<{
  findings: PresidioFinding[];
  anonymized: string | undefined;
}>;

/**
 * A cut evaluator text's findings from its pieces' answers (ADR-213), the overlap's repeats
 * merged per entity and a placed name found wherever it stands. No finding is dropped: one that
 * cannot be placed covers its piece, unmerged, and there is then no masked text.
 */
export function splitEvaluationOf({
  text,
  answers,
}: {
  text: string;
  answers: readonly PieceAnswer[];
}): EvaluationAnswer {
  const pieces = answers.map((answer) => evaluationFindingsOf({ text, answer }));
  const placed = withWholeSurnames({
    text,
    findings: withNamesAcrossPieces({
      text,
      pieces: answers.map(({ piece: { start, end } }, index) => ({
        start,
        end,
        findings: pieces[index]?.placed ?? [],
      })),
    }),
  });
  const unplaced = pieces.flatMap((piece) => piece.unplaced);
  return {
    findings: inCodePoints({ text, findings: [...mergedPerEntity(placed), ...unplaced] }),
    anonymized:
      unplaced.length === 0
        ? masked({ text, findings: placed, marker: (entity) => `<${entity}>` })
        : undefined,
  };
}

/** Overlapping findings of one entity as one; two entities on the same characters stay two. */
function mergedPerEntity(findings: readonly PresidioFinding[]): PresidioFinding[] {
  const entities = new Set(findings.map((finding) => finding.entity_type));
  return [...entities]
    .flatMap((entity) => mergeOverlapping(findings.filter((f) => f.entity_type === entity)))
    .toSorted((a, b) => a.start - b.start);
}

/** An uncut evaluator text's findings from its one answer, with the model's own masked text. */
export function singleEvaluationOf({
  text,
  answer,
}: {
  text: string;
  answer: Readonly<{ findings: unknown; anonymized: unknown }>;
}): EvaluationAnswer {
  const repaired = unfoldedWithoutPronouns({ text, answer });
  if (repaired.repaired) {
    const whole = repaired.findings.map((finding) => ({ ...finding, start: 0, end: text.length }));
    return { findings: inCodePoints({ text, findings: whole }), anonymized: repaired.anonymized };
  }
  const piece = { text: 0, start: 0, end: text.length, whole: true };
  const found = evaluationFindingsOf({ text, answer: { ...answer, piece } });
  const placed = withWholeSurnames({ text, findings: found.placed });
  const isAdded = placed.length > found.placed.length;
  const parsedCount = presidioFindingsSchema.safeParse(answer.findings);
  // A pronoun placed away leaves fewer findings than the model's mask has markers.
  const isFiltered =
    parsedCount.success &&
    found.unplaced.length === 0 &&
    found.placed.length < parsedCount.data.length;
  const modelMasked = typeof answer.anonymized === "string" ? answer.anonymized : undefined;
  return {
    findings: inCodePoints({
      text,
      findings: [...(isAdded ? mergedPerEntity(placed) : placed), ...found.unplaced],
    }),
    anonymized:
      isAdded || isFiltered
        ? masked({ text, findings: placed, marker: (entity) => `<${entity}>` })
        : modelMasked,
  };
}

/**
 * One piece's findings in the text's UTF-16 offsets: placed under the guards a redaction span
 * has, else each over the whole piece, where the model did find it.
 */
function evaluationFindingsOf({ text, answer }: { text: string; answer: PieceAnswer }): {
  placed: PresidioFinding[];
  unplaced: PresidioFinding[];
} {
  const placed = placedFindings({ text, answer });
  if (Array.isArray(placed)) return { placed, unplaced: [] };
  const { start, end } = answer.piece;
  const found = presidioFindingsSchema.parse(answer.findings);
  return { placed: [], unplaced: found.map((finding) => ({ ...finding, start, end })) };
}

function inCodePoints({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): PresidioFinding[] {
  const toCodePoint = codeUnitToCodepointConverter(text);
  return findings.map((finding) => ({
    ...finding,
    start: toCodePoint(finding.start),
    end: toCodePoint(finding.end),
  }));
}

/**
 * One cut piece's findings in the full text's UTF-16 offsets, once the piece passes both guards:
 * placeable, and its findings rebuild the model's own masked piece exactly.
 */
export function placedFindings({
  text,
  answer,
}: {
  text: string;
  answer: PieceAnswer;
}): PresidioFinding[] | Unplaceable {
  const pieceText = text.slice(answer.piece.start, answer.piece.end);
  const placement = piecePlacementOf(pieceText);
  if (placement !== "placeable") return { unplaceable: placement };
  const parsed = presidioFindingsSchema.safeParse(answer.findings);
  if (!parsed.success) return { unplaceable: "schema" };
  const rebuilt = rebuiltModelMask({ text: pieceText, findings: parsed.data });
  if (rebuilt.kind === "outside") return { unplaceable: "offsets" };
  const { findings } = rebuilt;
  if (rebuilt.masked !== answer.anonymized) return { unplaceable: "rebuild" };
  return findings
    .filter(
      (finding) =>
        finding.entity_type !== "PERSON" ||
        !isPronounName(pieceText.slice(finding.start, finding.end)),
    )
    .map((finding) => ({
      ...finding,
      start: finding.start + answer.piece.start,
      end: finding.end + answer.piece.start,
    }));
}

/** A rebuilt mask, or `outside` when a finding falls outside the text. */
type RebuiltMask =
  | Readonly<{ kind: "rebuilt"; findings: PresidioFinding[]; masked: string }>
  | Readonly<{ kind: "outside" }>;

/** `text` masked as the model masks it, from findings in code points, the findings in UTF-16. */
export function rebuiltModelMask({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): RebuiltMask {
  // Checked in code points first: the converter clamps an offset past the text's end.
  const codePoints = Array.from(text).length;
  if (findings.some((f) => f.start < 0 || f.end > codePoints || f.start >= f.end)) {
    return { kind: "outside" };
  }
  const toCodeUnit = codepointToCodeUnitConverter(text);
  const inCodeUnits = findings.map((finding) => ({
    ...finding,
    start: toCodeUnit(finding.start),
    end: toCodeUnit(finding.end),
  }));
  const rebuilt = masked({ text, findings: inCodeUnits, marker: (entity) => `<${entity}>` });
  return { kind: "rebuilt", findings: inCodeUnits, masked: rebuilt };
}

function masked({
  text,
  findings,
  marker,
}: {
  text: string;
  findings: readonly PresidioFinding[];
  marker: (entity: string) => string;
}): string {
  return maskRanges({ text, ranges: mergeOverlapping(findings), marker });
}

/** `text` with each range, in order and apart from the others, replaced by its marker. */
export function maskRanges({
  text,
  ranges,
  marker,
}: {
  text: string;
  ranges: readonly PresidioFinding[];
  marker: (entity: string) => string;
}): string {
  let out = "";
  let cursor = 0;
  for (const { entity_type, start, end } of ranges) {
    out += text.substring(cursor, start) + marker(entity_type);
    cursor = end;
  }
  return out + text.substring(cursor);
}

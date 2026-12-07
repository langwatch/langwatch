import {
  PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
  PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { formatPiiMarker } from "@langwatch/redaction";

import {
  clearingOfAnswer,
  codepointToCodeUnitConverter,
  codeUnitToCodepointConverter,
  mergeOverlapping,
  NAME_AND_PLACE_ENTITIES,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import { batchCharactersOf, MODEL_CALL_RULES } from "./pii-redaction-model.rules.ts";
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** Most characters one split call carries (ADR-207 decision 3). */
export const PII_REDACTION_MODEL_PIECE_CHARACTERS = 4_000;

/** Characters a piece repeats from the one before it, so a name across a cut is seen whole. */
const PII_REDACTION_MODEL_PIECE_OVERLAP = 200;

/** A call our own abort rejects holds its slot this long from its start: the model's 55 s + 5 s. */
export const PII_REDACTION_MODEL_ABORTED_SLOT_HOLD_MS = 60_000;

/** A warm call's time per character: 10 s for 4,000, from 4.4 s at 2,000 and 63 s at 20,000. */
const PII_REDACTION_MODEL_ESTIMATED_MS_PER_CHARACTER = 2.5;

/** A slice of one text, `[start, end)` in UTF-16; `whole` when it is the entire text. */
type SplitPiece = Readonly<{ text: number; start: number; end: number; whole: boolean }>;

/** One split call to the model: one or more pieces, at most 4,000 characters in all. */
export type SplitCall = Readonly<{ pieces: readonly SplitPiece[] }>;

/** How a span batch reaches the model: one call as today, split, or Presidio for its length. */
type SpanPlan =
  | Readonly<{ kind: "single" }>
  | Readonly<{ kind: "split"; calls: readonly SplitCall[] }>
  | Readonly<{ kind: "too_long" }>;

/** How an evaluator text reaches the model; `blank`: only characters the model trims, no call. */
type EvaluationPlan =
  | Readonly<{ kind: "single" | "blank" }>
  | Readonly<{ kind: "split"; calls: readonly SplitCall[] }>;

/** The model's answer for one piece, as its Presidio route returns it. */
export type PieceAnswer = Readonly<{ piece: SplitPiece; findings: unknown; anonymized: unknown }>;

/**
 * Whether a text's answer in a batch of `batchCharacters` is the one it gets sent on its own: one
 * call, a whole text packed into a split call, or a text long enough to be cut alone (cuts depend
 * on the text only). A text cut only because its batch was long is answered differently alone.
 */
export function isAnsweredAsAlone({
  text,
  batchCharacters,
}: {
  text: string;
  batchCharacters: number;
}): boolean {
  return (
    batchCharacters <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS ||
    text.length <= PII_REDACTION_MODEL_PIECE_CHARACTERS ||
    text.length > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS
  );
}

/** Whether a batch of `characters` goes to Presidio for its length (decision 2). */
export function isTooLongForModel({
  characters,
  splitting,
}: {
  characters: number;
  splitting: boolean;
}): boolean {
  if (characters <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS) return false;
  return !splitting || characters > PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS;
}

/** The plan for a span batch; `splitting` says whether this batch may split (decisions 8, 9). */
export function planSpan({
  texts,
  splitting,
}: {
  texts: readonly string[];
  splitting: boolean;
}): SpanPlan {
  const characters = batchCharactersOf(texts);
  if (isTooLongForModel({ characters, splitting })) return { kind: "too_long" };
  if (characters <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS) return { kind: "single" };
  const pieces = texts.flatMap((text, index) =>
    text.length <= PII_REDACTION_MODEL_PIECE_CHARACTERS
      ? [{ text: index, start: 0, end: text.length, whole: true }]
      : cutText({ text, index }),
  );
  return { kind: "split", calls: packCalls(pieces) };
}

/**
 * The plan for one evaluator text (ADR-213): one call up to 8,000 characters, else cut as a span
 * text is, whatever its length: a check waits for slots rather than refusing a long text.
 */
export function planEvaluationText({ text }: { text: string }): EvaluationPlan {
  if (batchCharactersOf([text]) <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS) {
    return { kind: "single" };
  }
  const calls = packCalls(cutText({ text, index: 0 }));
  return calls.length === 0 ? { kind: "blank" } : { kind: "split", calls };
}

/**
 * A long text cut at whitespace; the next piece starts at the word holding the character 200
 * before the cut, or at that character inside one long word. Every cut overlaps by 200 or more,
 * and no piece starts or ends on a character the model trims (ADR-207 decision 3).
 */
function cutText({ text, index }: { text: string; index: number }): SplitPiece[] {
  const pieces: SplitPiece[] = [];
  let start = skipSpaces({ text, from: 0 });
  let end = text.length;
  while (end > start && isPythonSpace(text[end - 1])) end--;
  const last = end;
  while (start < last) {
    if (last - start <= PII_REDACTION_MODEL_PIECE_CHARACTERS) {
      pieces.push({ text: index, start, end: last, whole: false });
      break;
    }
    end = cutBefore({ text, start });
    pieces.push({ text: index, start, end, whole: false });
    start = nextStart({ text, start, end });
  }
  return pieces;
}

/**
 * Where the piece after [start, end) starts, always past `start`: the word holding (or ending
 * before) the character 200 before `end`, else that character inside a long word. Within 1,000
 * of `end` only: a value never spans 800 spaces, so after such a run the next starts past it.
 */
function nextStart({ text, start, end }: { text: string; start: number; end: number }): number {
  const overlapAt = end - PII_REDACTION_MODEL_PIECE_OVERLAP;
  const floor = Math.max(start + 1, end - PII_REDACTION_MODEL_PIECE_CHARACTERS / 4);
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
 * Where a piece from `start` ends: before the last whitespace run within 4,000, unless that
 * leaves under 2,000; then a hard cut at 4,000, inside a long word, which the overlap covers.
 */
function cutBefore({ text, start }: { text: string; start: number }): number {
  const limit = start + PII_REDACTION_MODEL_PIECE_CHARACTERS;
  let end = limit;
  while (end > start && !isPythonSpace(text[end])) end--;
  while (end > start && isPythonSpace(text[end - 1])) end--;
  if (end - start >= PII_REDACTION_MODEL_PIECE_CHARACTERS / 2) return end;
  end = offLowSurrogate({ text, at: limit });
  while (end > start && isPythonSpace(text[end - 1])) end--;
  return end;
}

/** `at`, or one back when it would split a surrogate pair, so no piece holds half a character. */
function offLowSurrogate({ text, at }: { text: string; at: number }): number {
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
}

function skipSpaces({ text, from }: { text: string; from: number }): number {
  let at = from;
  while (at < text.length && isPythonSpace(text[at])) at++;
  return at;
}

/** A cut piece is a call of its own; whole texts share calls, first fit, 4,000 at most. */
function packCalls(pieces: readonly SplitPiece[]): SplitCall[] {
  const calls: SplitPiece[][] = pieces.filter((piece) => !piece.whole).map((piece) => [piece]);
  const wholes: { pieces: SplitPiece[]; size: number }[] = [];
  for (const piece of pieces.filter((candidate) => candidate.whole)) {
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

/** Whether a split span's calls can finish inside the span budget on `slots` slots, warm. */
export function fitsSpanBudget({
  calls,
  slots,
}: {
  calls: readonly SplitCall[];
  slots: number;
}): boolean {
  return slots >= 1 && estimatedSpanMs({ calls, slots }) <= MODEL_CALL_RULES.split.budgetMs;
}

/** How long a split span's calls take warm on `slots` slots, each slot taking the next call. */
export function estimatedSpanMs({
  calls,
  slots,
}: {
  calls: readonly SplitCall[];
  slots: number;
}): number {
  const busyUntil = Array.from({ length: Math.max(slots, 1) }, () => 0);
  for (const call of calls) {
    const characters = call.pieces.reduce((total, piece) => total + piece.end - piece.start, 0);
    const soonest = busyUntil.indexOf(Math.min(...busyUntil));
    busyUntil[soonest] =
      (busyUntil[soonest] ?? 0) + characters * PII_REDACTION_MODEL_ESTIMATED_MS_PER_CHARACTER;
  }
  return Math.max(...busyUntil);
}

/** The fewest slots, up to `maxSlots`, on which the span fits its budget; 0 when none does. */
export function fewestFittingSlots({
  calls,
  maxSlots,
}: {
  calls: readonly SplitCall[];
  maxSlots: number;
}): number {
  for (let slots = 1; slots <= Math.min(maxSlots, calls.length); slots++) {
    if (fitsSpanBudget({ calls, slots })) return slots;
  }
  return 0;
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
function mayReadAsJson(piece: string): boolean {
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

/** Each text cleared from every piece's answer, or why a piece cannot be placed. */
export function clearSplitSpan({
  texts,
  answers,
  spareNamesAndPlaces,
}: {
  texts: readonly string[];
  answers: readonly PieceAnswer[];
  spareNamesAndPlaces?: readonly boolean[] | undefined;
}): (string | null)[] | Unplaceable {
  const found = texts.map((): PresidioFinding[] => []);
  const whole = new Map<number, PieceAnswer>();
  for (const answer of answers) {
    const { piece } = answer;
    if (piece.whole) {
      whole.set(piece.text, answer);
      continue;
    }
    const placed = placedFindings({ text: texts[piece.text] ?? "", answer });
    if (!Array.isArray(placed)) return placed;
    found[piece.text]?.push(...placed);
  }
  if (lacksMaskedText({ texts, whole })) return { unplaceable: "no_masked" };
  return texts.map((text, index) => {
    const spared = spareNamesAndPlaces?.[index] ?? false;
    const wholeAnswer = whole.get(index);
    if (wholeAnswer) {
      const clearing = clearingOfAnswer({
        input: text,
        rawResponse: { results: wholeAnswer.findings, anonymized: wholeAnswer.anonymized },
        spareNamesAndPlaces: spared,
      });
      return clearing.kind === "redacted" ? clearing.text : null;
    }
    const kept = (found[index] ?? []).filter(
      (finding) => !spared || !NAME_AND_PLACE_ENTITIES.has(finding.entity_type),
    );
    return kept.length === 0 ? null : masked({ text, findings: kept, marker: formatPiiMarker });
  });
}

/** The model masks every text it processes; only a blank one comes back without it, or empty. */
function lacksMaskedText({
  texts,
  whole,
}: {
  texts: readonly string[];
  whole: ReadonlyMap<number, PieceAnswer>;
}): boolean {
  return [...whole].some(
    ([index, answer]) =>
      (typeof answer.anonymized !== "string" || answer.anonymized === "") &&
      !Array.from(texts[index] ?? "").every((char) => isPythonSpace(char)),
  );
}

/** How many masked ranges a cleared split span holds, for its usage line. */
export function splitFindingsCount({
  texts,
  answers,
}: {
  texts: readonly string[];
  answers: readonly PieceAnswer[];
}): number {
  return shiftedFindings({ texts, answers }).reduce(
    (total, findings) => total + mergeOverlapping(findings).length,
    0,
  );
}

/**
 * One evaluator text's findings from its pieces' answers (ADR-213), in the text's code points as
 * the model gives them, the overlap's repeats merged. Every finding counts, but the masked text
 * is left out when a piece's offsets may not index its raw characters.
 */
export function splitEvaluationOf({
  text,
  answers,
}: {
  text: string;
  answers: readonly PieceAnswer[];
}): { findings: PresidioFinding[]; anonymized: string | undefined } {
  const merged = mergeOverlapping(shiftedFindings({ texts: [text], answers })[0] ?? []);
  const toCodePoint = codeUnitToCodepointConverter(text);
  const findings = merged.map((finding) => ({
    ...finding,
    start: toCodePoint(finding.start),
    end: toCodePoint(finding.end),
  }));
  const placeable = answers.every(({ piece }) =>
    isPlaceablePiece(pieceTextOf({ texts: [text], piece })),
  );
  return { findings, anonymized: placeable ? maskedEvaluationText({ text, findings }) : undefined };
}

/** An evaluator text masked from code-point findings, as the model masks it: `<ENTITY>` each. */
export function maskedEvaluationText({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): string {
  const toCodeUnit = codepointToCodeUnitConverter(text);
  const placed = findings.map((finding) => ({
    ...finding,
    start: toCodeUnit(finding.start),
    end: toCodeUnit(finding.end),
  }));
  return masked({ text, findings: placed, marker: (entity) => `<${entity}>` });
}

/** Each text's findings from its pieces' answers, shifted into the text's UTF-16 offsets. */
function shiftedFindings({
  texts,
  answers,
}: {
  texts: readonly string[];
  answers: readonly PieceAnswer[];
}): PresidioFinding[][] {
  const found = texts.map((): PresidioFinding[] => []);
  for (const answer of answers) {
    const parsed = presidioFindingsSchema.safeParse(answer.findings);
    if (!parsed.success) continue;
    const { piece } = answer;
    // A cut piece's code points become the text's code units, as when it was masked.
    const toCodeUnit = piece.whole
      ? (offset: number) => offset
      : codepointToCodeUnitConverter((texts[piece.text] ?? "").slice(piece.start, piece.end));
    const shift = piece.whole ? 0 : piece.start;
    found[piece.text]?.push(
      ...parsed.data.map((finding) => ({
        ...finding,
        start: toCodeUnit(finding.start) + shift,
        end: toCodeUnit(finding.end) + shift,
      })),
    );
  }
  return found;
}

/**
 * One cut piece's findings in the full text's UTF-16 offsets, once the piece passes both guards:
 * placeable, and its findings rebuild the model's own masked piece exactly.
 */
function placedFindings({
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
  // Checked in code points first: the converter clamps an offset past the piece's end.
  const codePoints = Array.from(pieceText).length;
  if (parsed.data.some((f) => f.start < 0 || f.end > codePoints || f.start >= f.end)) {
    return { unplaceable: "offsets" };
  }
  const toCodeUnit = codepointToCodeUnitConverter(pieceText);
  const findings = parsed.data.map((finding) => ({
    ...finding,
    start: toCodeUnit(finding.start),
    end: toCodeUnit(finding.end),
  }));
  const rebuilt = masked({ text: pieceText, findings, marker: (entity) => `<${entity}>` });
  if (rebuilt !== answer.anonymized) return { unplaceable: "rebuild" };
  return findings.map((finding) => ({
    ...finding,
    start: finding.start + answer.piece.start,
    end: finding.end + answer.piece.start,
  }));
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
  let out = "";
  let cursor = 0;
  for (const { entity_type, start, end } of mergeOverlapping(findings)) {
    out += text.substring(cursor, start) + marker(entity_type);
    cursor = end;
  }
  return out + text.substring(cursor);
}

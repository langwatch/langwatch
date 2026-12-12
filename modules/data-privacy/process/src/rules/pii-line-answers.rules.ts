/**
 * Strict redaction by lines (ADR-207 decision 16): a line the model answered in the last day is
 * cleared from that answer and only the other lines are sent; random tokens are never sent.
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import { subtractProtectedRanges } from "@langwatch/redaction/pii";

import {
  codeUnitToCodepointConverter,
  mergeOverlapping,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import { type PlacedPiece, withNamesAcrossPieces } from "./pii-names-across-pieces.rules.ts";
import {
  type ClearedText,
  clearWholeText,
  cutText,
  isBlankText,
  maskRanges,
  mayReadAsJson,
  type PieceAnswer,
  PII_REDACTION_MODEL_PIECE_CHARACTERS,
  piecePlacementOf,
  placedFindings,
  rebuiltModelMask,
  skipSpaces,
  SPAN_PIECES,
  type SplitPiece,
  textPiecesOf,
  type Unplaceable,
  withoutNamesAndPlaces,
} from "./pii-redaction-split.rules.ts";
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** Shorter lines are sent every time: alone, a name or a number is too open to context to reuse. */
export const PII_LINE_ANSWER_MIN_CHARACTERS = 40;

/** How long a line's answer is reused: an agent's prompt repeats all day. */
export const PII_LINE_ANSWER_TTL_MS = 24 * 60 * 60_000;

/** The fewest characters of a hex run that is never sent: a trace id or a digest. */
const SKIPPED_HEX_CHARACTERS = 32;

/** The fewest characters of a base64 or random token that is never sent. */
const SKIPPED_TOKEN_CHARACTERS = 64;

/** Bits per character over which a token reads as random, not as words. */
const SKIPPED_TOKEN_ENTROPY = 4.5;

/** Below this share of vowels among its letters, a token holds no words. */
const SKIPPED_TOKEN_VOWEL_SHARE = 0.3;

type Range = Readonly<{ start: number; end: number }>;

/**
 * One line of a text, trimmed: `cacheable` lines are reused, `short` ones are always sent, `inert`
 * ones (no letter or digit) are never sent. No skipped token stands between lines of one `block`.
 */
export type Segment = Range & Readonly<{ block: number; kind: "cacheable" | "short" | "inert" }>;

/** A text as lines, what is never sent, and the markers a mask never covers. */
export type TextLayout = Readonly<{
  segments: readonly Segment[];
  skipped: readonly Range[];
  markers: readonly Range[];
}>;

/** A line cleared from an earlier answer: its findings in the whole text's UTF-16 offsets. */
export type HeldLine = Range & Readonly<{ findings: readonly PresidioFinding[] }>;

/** How a text reaches the model: not at all, as it did before lines (`fresh`), or by lines. */
export type TextPlan =
  | Readonly<{ kind: "blank" }>
  | Readonly<{ kind: "fresh" }>
  | Readonly<{ kind: "lines"; held: readonly HeldLine[] }>;

/** A batch's plan: each text's way and the pieces sent for all of them. */
export type BatchPlan = Readonly<{ texts: readonly TextPlan[]; pieces: readonly SplitPiece[] }>;

/** A line's answer to keep: its findings in its own code points, as the model gives them. */
export type LineAnswer = Readonly<{ text: string; findings: readonly PresidioFinding[] }>;

/** A cleared batch, how many ranges it masked, and the line answers worth keeping. */
export type ClearedBatch = Readonly<{
  texts: (string | null)[];
  findings: number;
  lines: LineAnswer[];
}>;

/** `text` as lines, real or escaped (`\n` in JSON), cut again around every skipped token. */
export function layoutOf(text: string): TextLayout {
  const skipped = skippedRangesOf(text);
  const cuts = [...lineBreaksOf(text), ...skipped.map((range) => ({ ...range, skip: true }))]
    .toSorted((a, b) => a.start - b.start)
    .reduce<(Range & { skip: boolean })[]>((merged, cut) => {
      const last = merged.at(-1);
      if (last && cut.start <= last.end) {
        merged[merged.length - 1] = {
          start: last.start,
          end: Math.max(last.end, cut.end),
          skip: last.skip || cut.skip === true,
        };
      } else merged.push({ ...cut, skip: cut.skip === true });
      return merged;
    }, []);
  const segments: Segment[] = [];
  let block = 0;
  let from = 0;
  for (const cut of [...cuts, { start: text.length, end: text.length, skip: false }]) {
    const segment = trimmedRange({ text, start: from, end: cut.start });
    if (segment.end > segment.start)
      segments.push({ ...segment, block, kind: kindOf(text.slice(segment.start, segment.end)) });
    if (cut.skip) block++;
    from = cut.end;
  }
  return { segments, skipped, markers: redactionMarkerRanges(text) };
}

function kindOf(line: string): Segment["kind"] {
  if (!/[\p{L}\p{N}]/u.test(line)) return "inert";
  return line.length >= PII_LINE_ANSWER_MIN_CHARACTERS ? "cacheable" : "short";
}

/** `[start, end)` less the spaces the model trims at both ends; empty when it is only spaces. */
function trimmedRange({ text, start, end }: { text: string } & Range): Range {
  const from = Math.min(skipSpaces({ text, from: start }), end);
  let to = end;
  while (to > from && isPythonSpace(text[to - 1])) to--;
  return { start: from, end: to };
}

/** Real line breaks, and `\n` or `\r` escapes a JSON string holds (an odd run of backslashes). */
function lineBreaksOf(text: string): (Range & { skip?: false })[] {
  const breaks: Range[] = [];
  for (const match of text.matchAll(/[\r\n]+|(\\+)(?:[nr]|u000[aAdD])/g)) {
    const slashes = match[1];
    if (slashes === undefined) {
      breaks.push({ start: match.index, end: match.index + match[0].length });
    } else if (slashes.length % 2 === 1) {
      breaks.push({ start: match.index + slashes.length - 1, end: match.index + match[0].length });
    }
  }
  return breaks;
}

/**
 * Runs the model is never sent and that are never masked: a data URI's base64, a hex run (a
 * digest, a trace id), and a long token that reads as random, with too few vowels to hold words.
 */
export function skippedRangesOf(text: string): Range[] {
  const ranges: Range[] = [];
  for (const match of text.matchAll(/;base64,([A-Za-z0-9+/]{16,}={0,2})/g)) {
    const start = match.index + match[0].length - (match[1]?.length ?? 0);
    ranges.push({ start, end: match.index + match[0].length });
  }
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{32,}={0,2}/g)) {
    const inside = ranges.some((range) => range.start <= match.index && match.index < range.end);
    if (inside) continue;
    const token = match[0];
    if (isHexRun(token) || isRandomToken(token)) {
      ranges.push({ start: match.index, end: match.index + token.length });
    }
  }
  return ranges.toSorted((a, b) => a.start - b.start);
}

function isHexRun(token: string): boolean {
  return (
    token.length >= SKIPPED_HEX_CHARACTERS &&
    /^[0-9a-fA-F]+$/.test(token) &&
    /\d/.test(token) &&
    /[a-fA-F]/.test(token)
  );
}

function isRandomToken(token: string): boolean {
  if (token.length < SKIPPED_TOKEN_CHARACTERS) return false;
  const mixed = /\d/.test(token) && /[a-z]/.test(token);
  if (!mixed || !/[A-Z]/.test(token)) return false;
  const letters = token.replace(/[^A-Za-z]/g, "");
  const vowels = letters.replace(/[^aeiouAEIOU]/g, "").length;
  return (
    vowels / letters.length < SKIPPED_TOKEN_VOWEL_SHARE && entropyOf(token) >= SKIPPED_TOKEN_ENTROPY
  );
}

/** Shannon entropy of a token, in bits per character. */
function entropyOf(token: string): number {
  const counts = new Map<string, number>();
  for (const char of token) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / token.length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

/** The held line its earlier answer gives, in the text's offsets; none when the answer misfits. */
export function findHeldLines({
  text,
  segment,
  findings,
}: {
  text: string;
  segment: Range;
  findings: readonly PresidioFinding[];
}): HeldLine[] {
  const line = text.slice(segment.start, segment.end);
  const rebuilt = rebuiltModelMask({ text: line, findings });
  if (rebuilt.kind !== "rebuilt") return [];
  const shifted = rebuilt.findings.map((finding) => ({
    ...finding,
    start: finding.start + segment.start,
    end: finding.end + segment.start,
  }));
  return [{ ...segment, findings: shifted }];
}

/** Whether the model would read the whole text as JSON and so unfold its escapes. */
function readsAsEscapedJson(text: string): boolean {
  return text.includes("\\") && mayReadAsJson(text);
}

/**
 * What a batch sends. `splitting`: the batch goes in split calls, so a run of new lines is at
 * most a piece; else all of it goes in one call, so a run is as long as its lines are together.
 * A text nothing of which is held, with nothing skipped, goes as before lines (`fresh`).
 */
export function planBatch({
  texts,
  layouts,
  held,
  splitting,
}: {
  texts: readonly string[];
  layouts: readonly TextLayout[];
  /** Per text, per segment of its layout: its earlier answer, if any. */
  held: readonly (readonly (HeldLine | undefined)[])[];
  splitting: boolean;
}): BatchPlan {
  const plans: TextPlan[] = [];
  const pieces: SplitPiece[] = [];
  const most = splitting
    ? PII_REDACTION_MODEL_PIECE_CHARACTERS
    : PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS;
  texts.forEach((text, index) => {
    if (isBlankText(text)) return plans.push({ kind: "blank" });
    const layout = layouts[index] ?? layoutOf(text);
    const heldLines = held[index] ?? [];
    const fits = text.length <= PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS;
    const fresh =
      !heldLines.some(Boolean) &&
      layout.skipped.length === 0 &&
      !(fits && readsAsEscapedJson(text));
    const runs = fresh ? "unplaceable" : lineRunsOf({ text, index, layout, held: heldLines, most });
    if (runs !== "unplaceable") {
      plans.push({ kind: "lines", held: heldLines.filter((line) => line !== undefined) });
      pieces.push(...runs);
      return;
    }
    plans.push({ kind: "fresh" });
    pieces.push(...textPiecesOf({ text, index }));
  });
  return { texts: plans, pieces };
}

/**
 * The runs of a text's lines with no earlier answer, each up to `most` characters, never across a
 * skipped token; a single line longer than that is cut as a long text is. `unplaceable` when a
 * line would read as JSON on its own, so the text goes as before lines.
 */
function lineRunsOf({
  text,
  index,
  layout,
  held,
  most,
}: {
  text: string;
  index: number;
  layout: TextLayout;
  held: readonly (HeldLine | undefined)[];
  most: number;
}): SplitPiece[] | "unplaceable" {
  const runs: Segment[][] = [];
  let run: Segment[] = [];
  const flush = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };
  layout.segments.forEach((segment, at) => {
    if (segment.kind === "inert") return;
    if (held[at]) return flush();
    const first = run[0];
    if (first && (first.block !== segment.block || segment.end - first.start > most)) flush();
    run.push(segment);
  });
  flush();
  const pieces: SplitPiece[] = [];
  for (const lines of runs) {
    const placed = runPieces({ text, index, lines, most });
    if (placed === "unplaceable") return placed;
    pieces.push(...placed);
  }
  return pieces;
}

function runPieces({
  text,
  index,
  lines,
  most,
}: {
  text: string;
  index: number;
  lines: readonly Segment[];
  most: number;
}): SplitPiece[] | "unplaceable" {
  const start = lines[0]?.start ?? 0;
  const end = lines.at(-1)?.end ?? start;
  if (end - start > most) {
    return cutText({ text, index, size: SPAN_PIECES, from: start, to: end });
  }
  const run: SplitPiece = { text: index, start, end, whole: false, lines: true };
  if (piecePlacementOf(text.slice(start, end)) === "placeable") return [run];
  if (lines.length === 1) return "unplaceable";
  const pieces: SplitPiece[] = [];
  for (const line of lines) {
    const alone = runPieces({ text, index, lines: [line], most });
    if (alone === "unplaceable") return alone;
    pieces.push(...alone);
  }
  return pieces;
}

/**
 * Each text cleared from its pieces' answers and its held lines, and the answers of its sent lines
 * to keep. A text sent whole whose findings place exactly is masked from them; else it keeps the
 * model's own masked text, as before lines. A cut piece or run that does not place fails the batch.
 */
export function clearPlannedBatch({
  texts,
  layouts,
  plan,
  answers,
  spareNamesAndPlaces,
}: {
  texts: readonly string[];
  layouts: readonly TextLayout[];
  plan: BatchPlan;
  answers: readonly PieceAnswer[];
  spareNamesAndPlaces?: readonly boolean[] | undefined;
}): ClearedBatch | Unplaceable {
  const cleared: (string | null)[] = [];
  const lines: LineAnswer[] = [];
  let findings = 0;
  for (const [index, text] of texts.entries()) {
    const own = answers.filter((answer) => answer.piece.text === index);
    const placed = placedPiecesOf({ text, answers: own });
    if ("unplaceable" in placed) return placed;
    const textPlan = plan.texts[index];
    const one = clearText({
      text,
      layout: layouts[index] ?? layoutOf(text),
      held: textPlan?.kind === "lines" ? textPlan.held : [],
      placed,
      spared: spareNamesAndPlaces?.[index] ?? false,
    });
    cleared.push(one.text);
    findings += one.findings;
    lines.push(...one.lines);
  }
  return { texts: cleared, findings, lines };
}

/** One text cleared from its placed pieces and held lines, or from the model's masked text. */
function clearText({
  text,
  layout,
  held,
  placed,
  spared,
}: {
  text: string;
  layout: TextLayout;
  held: readonly HeldLine[];
  placed: PlacedText;
  spared: boolean;
}): ClearedText & Readonly<{ lines: LineAnswer[] }> {
  if (placed.kind === "masked") {
    const whole = clearWholeText({ text, answer: placed.answer, spared });
    const masked = whole.text === null ? null : withoutNestedMarkers({ text, cleared: whole.text });
    return { text: masked, findings: whole.findings, lines: [] };
  }
  const pieces = [...held, ...placed.pieces];
  const raw = pieces.flatMap((piece) => piece.findings);
  const spread = placed.whole ? raw : withNamesAcrossPieces({ text, pieces });
  const kept = spared ? withoutNamesAndPlaces(raw) : spread;
  const ranges = mergeOverlapping(
    unprotected({ findings: kept, ranges: [...layout.markers, ...layout.skipped] }),
  );
  return {
    text: ranges.length === 0 ? null : maskRanges({ text, ranges, marker: formatPiiMarker }),
    findings: ranges.length,
    lines: lineAnswersOf({ text, layout, held, sent: placed.pieces }),
  };
}

/** A text's sent pieces placed in its offsets, or its whole answer kept as the model masked it. */
type PlacedText =
  | Readonly<{ kind: "placed"; pieces: PlacedPiece[]; whole: boolean }>
  | Readonly<{ kind: "masked"; answer: PieceAnswer }>;

function placedPiecesOf({
  text,
  answers,
}: {
  text: string;
  answers: readonly PieceAnswer[];
}): PlacedText | Unplaceable {
  const whole = answers.find((answer) => answer.piece.whole);
  if (whole) {
    if (lacksMask({ text, answer: whole })) return { unplaceable: "no_masked" };
    const found = placedWhole({ text, answer: whole });
    if (found.kind === "unplaced") return { kind: "masked", answer: whole };
    const range = trimmedRange({ text, start: 0, end: text.length });
    return { kind: "placed", pieces: [{ ...range, findings: found.findings }], whole: true };
  }
  const pieces: PlacedPiece[] = [];
  for (const answer of answers) {
    const found = placedFindings({ text, answer });
    if (!Array.isArray(found)) return found;
    pieces.push({ start: answer.piece.start, end: answer.piece.end, findings: found });
  }
  return { kind: "placed", pieces, whole: false };
}

/** The model masks every text it processes; only a blank one comes back without it. */
function lacksMask({ text, answer }: { text: string; answer: PieceAnswer }): boolean {
  return (typeof answer.anonymized !== "string" || answer.anonymized === "") && !isBlankText(text);
}

/**
 * A whole text's findings in its UTF-16 offsets when they index its raw characters: it does not
 * read as JSON, and they rebuild the model's masked text of it, trimmed as the model trims it.
 */
function placedWhole({
  text,
  answer,
}: {
  text: string;
  answer: PieceAnswer;
}): Readonly<{ kind: "placed"; findings: PresidioFinding[] }> | Readonly<{ kind: "unplaced" }> {
  const range = trimmedRange({ text, start: 0, end: text.length });
  const content = text.slice(range.start, range.end);
  if (readsAsEscapedJson(content)) return { kind: "unplaced" };
  const parsed = presidioFindingsSchema.safeParse(answer.findings);
  if (!parsed.success) return { kind: "unplaced" };
  const rebuilt = rebuiltModelMask({ text: content, findings: parsed.data });
  if (rebuilt.kind !== "rebuilt" || rebuilt.masked !== answer.anonymized) {
    return { kind: "unplaced" };
  }
  const findings = rebuilt.findings.map((finding) => ({
    ...finding,
    start: finding.start + range.start,
    end: finding.end + range.start,
  }));
  return { kind: "placed", findings };
}

/** Findings less every character of a marker or skipped token, so none is masked again. */
function unprotected({
  findings,
  ranges,
}: {
  findings: readonly PresidioFinding[];
  ranges: readonly Range[];
}): PresidioFinding[] {
  if (ranges.length === 0) return [...findings];
  return findings.flatMap((finding) =>
    subtractProtectedRanges(finding, ranges).map(({ start, end }) => ({ ...finding, start, end })),
  );
}

/**
 * The model's own masked text, which cannot be placed, with a marker it masked again put back:
 * `<[PERSON]>` and `[[PERSON]]` become `[PERSON]`. Only for a text that held a marker.
 */
function withoutNestedMarkers({ text, cleared }: { text: string; cleared: string }): string {
  if (redactionMarkerRanges(text).length === 0) return cleared;
  return cleared.replace(/<\[([A-Z][A-Z0-9_]*)\]>|\[\[([A-Z][A-Z0-9_]*)\]\]/g, (_, a, b) =>
    formatPiiMarker(String(a ?? b)),
  );
}

/**
 * The answers of a text's sent cacheable lines: each one wholly inside the sent pieces, with the
 * model's findings that fall in it, cut to it and in its own code points.
 */
function lineAnswersOf({
  text,
  layout,
  held,
  sent,
}: {
  text: string;
  layout: TextLayout;
  held: readonly HeldLine[];
  sent: readonly PlacedPiece[];
}): LineAnswer[] {
  if (sent.length === 0) return [];
  const covered = mergeOverlapping(
    sent.map(({ start, end }) => ({ entity_type: "", start, end, score: 0 })),
  );
  const found = sent.flatMap((piece) => piece.findings);
  const isHeld = new Set(held.map(({ start }) => start));
  return layout.segments.flatMap((segment) => {
    if (segment.kind !== "cacheable" || isHeld.has(segment.start)) return [];
    if (!covered.some((range) => range.start <= segment.start && segment.end <= range.end)) {
      return [];
    }
    const line = text.slice(segment.start, segment.end);
    const toCodePoint = codeUnitToCodepointConverter(line);
    const inLine = mergeOverlapping(
      found
        .filter((finding) => finding.start < segment.end && finding.end > segment.start)
        .map((finding) => ({
          ...finding,
          start: Math.max(finding.start, segment.start) - segment.start,
          end: Math.min(finding.end, segment.end) - segment.start,
        })),
    ).map((finding) => ({
      ...finding,
      start: toCodePoint(finding.start),
      end: toCodePoint(finding.end),
    }));
    return [{ text: line, findings: inLine }];
  });
}

/** The characters a plan sends: a text read whole counts whole, a text by lines its sent runs. */
export function sentCharactersOf({
  texts,
  plan,
}: {
  texts: readonly string[];
  plan: BatchPlan;
}): number {
  return texts.reduce((total, text, index) => {
    const textPlan = plan.texts[index];
    if (textPlan?.kind === "fresh") return total + text.length;
    if (textPlan?.kind !== "lines") return total;
    const runs = plan.pieces
      .filter((piece) => piece.text === index)
      .map(({ start, end }) => ({ entity_type: "", start, end, score: 0 }));
    return mergeOverlapping(runs).reduce((sum, run) => sum + run.end - run.start, total);
  }, 0);
}

/**
 * Strict redaction by lines (ADR-207 decision 16): each text cleared from its sent lines' answers
 * and its held lines, and the answers of its sent lines to keep for a day.
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import { subtractProtectedRanges } from "@langwatch/redaction/pii";

import { overlappingIn } from "./covering-ranges.rules.ts";
import {
  codeUnitToCodepointConverter,
  isPronounName,
  mergeOverlapping,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import {
  layoutOf,
  type Range,
  readsAsEscapedJson,
  type Segment,
  type TextLayout,
  trimmedRange,
} from "./pii-line-layout.rules.ts";
import type { BatchPlan, HeldLine } from "./pii-line-plan.rules.ts";
import { type PlacedPiece, withNamesAcrossPieces } from "./pii-names-across-pieces.rules.ts";
import {
  type ClearedText,
  clearWholeText,
  isBlankText,
  maskRanges,
  type PieceAnswer,
  placedFindings,
  rebuiltModelMask,
  type Unplaceable,
  withoutNamesAndPlaces,
} from "./pii-redaction-split.rules.ts";
import { withWholeSurnames } from "./pii-surname-first.rules.ts";

/** How long a line's answer is reused: an agent's prompt repeats all day. */
export const PII_LINE_ANSWER_TTL_MS = 24 * 60 * 60_000;

/**
 * A line's answer to keep: its findings in its own code points, as the model gives them, and the
 * listed field it was a value of, under which alone it is kept.
 */
export type LineAnswer = Readonly<{
  text: string;
  findings: readonly PresidioFinding[];
  field?: string | undefined;
}>;

/**
 * Whether a line is asked for and kept: one long enough to reuse alone, or a listed field's whole
 * value on one line, which follows its key in the packed text. A short line of a multi-line value
 * reaches the model bare, so it is always sent (ADR-207 decisions 16 and 18).
 */
export function isKeptLine({
  layout,
  segment,
  field,
}: {
  layout: TextLayout;
  segment: Segment;
  field: string | undefined;
}): boolean {
  if (segment.kind === "cacheable") return true;
  if (segment.kind !== "short" || field === undefined) return false;
  return layout.segments.length === 1;
}

/** A cleared batch, how many ranges it masked, and the line answers worth keeping. */
export type ClearedBatch = Readonly<{
  texts: (string | null)[];
  findings: number;
  lines: LineAnswer[];
}>;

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
  fields,
}: {
  texts: readonly string[];
  layouts: readonly TextLayout[];
  plan: BatchPlan;
  answers: readonly PieceAnswer[];
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  /** Per text, the listed field it is the value of: its short lines are kept too. */
  fields?: readonly (string | undefined)[] | undefined;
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
      field: fields?.[index],
    });
    cleared.push(one.text);
    findings += one.findings;
    lines.push(...one.lines);
  }
  return { texts: cleared, findings, lines: unitedLineAnswers(lines) };
}

/**
 * One answer per line text, holding every finding of each place it was answered in: a name the
 * model found in only one place is kept.
 */
export function unitedLineAnswers(lines: readonly LineAnswer[]): LineAnswer[] {
  const byText = new Map<string, LineAnswer & { findings: PresidioFinding[] }>();
  for (const { text, findings, field } of lines) {
    const key = JSON.stringify([field ?? null, text]);
    const kept = byText.get(key);
    if (kept) kept.findings.push(...findings);
    else byText.set(key, { text, field, findings: [...findings] });
  }
  return [...byText.values()].map(({ text, field, findings }) => ({
    text,
    findings: mergeOverlapping(findings),
    ...(field === undefined ? {} : { field }),
  }));
}

/** One text cleared from its placed pieces and held lines, or from the model's masked text. */
function clearText({
  text,
  layout,
  held,
  placed,
  spared,
  field,
}: {
  text: string;
  layout: TextLayout;
  held: readonly HeldLine[];
  placed: PlacedText;
  spared: boolean;
  field: string | undefined;
}): ClearedText & Readonly<{ lines: LineAnswer[] }> {
  if (placed.kind === "masked") {
    const whole = clearWholeText({ text, answer: placed.answer, spared });
    const masked = whole.text === null ? null : withoutNestedMarkers({ text, cleared: whole.text });
    return { text: masked, findings: whole.findings, lines: [] };
  }
  const pieces = [...held, ...placed.pieces];
  const raw = pieces.flatMap((piece) => piece.findings);
  const spread = withWholeSurnames({
    text,
    findings: placed.whole ? raw : withNamesAcrossPieces({ text, pieces }),
  });
  const kept = spared ? withoutNamesAndPlaces(raw) : spread;
  const ranges = mergeOverlapping(
    unprotected({ findings: kept, ranges: [...layout.markers, ...layout.skipped] }),
  );
  return {
    text: ranges.length === 0 ? null : maskRanges({ text, ranges, marker: formatPiiMarker }),
    findings: ranges.length,
    lines: lineAnswersOf({ text, layout, held, sent: placed.pieces, field }),
  };
}

/** A text's sent pieces placed in its offsets, or its whole answer kept as the model masked it. */
type PlacedText =
  | Readonly<{ kind: "placed"; pieces: PlacedPiece[]; whole: boolean }>
  | Readonly<{ kind: "masked"; answer: PieceAnswer }>;

/**
 * What the model found in a text from all its pieces' answers, in its UTF-16 offsets; `unplaced`
 * when they do not index its characters.
 */
export function placedTextFindings({
  text,
  answers,
}: {
  text: string;
  answers: readonly PieceAnswer[];
}): Readonly<{ kind: "placed"; findings: PresidioFinding[] }> | Readonly<{ kind: "unplaced" }> {
  const placed = placedPiecesOf({ text, answers });
  if ("unplaceable" in placed || placed.kind === "masked") return { kind: "unplaced" };
  return { kind: "placed", findings: placed.pieces.flatMap((piece) => piece.findings) };
}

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
  const findings = rebuilt.findings
    .filter(
      (finding) =>
        finding.entity_type !== "PERSON" ||
        !isPronounName(content.slice(finding.start, finding.end)),
    )
    .map((finding) => ({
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
  const protectedAt = overlappingIn(ranges);
  return findings.flatMap((finding) =>
    subtractProtectedRanges(finding, protectedAt(finding)).map(({ start, end }) => ({
      ...finding,
      start,
      end,
    })),
  );
}

const NESTED_MARKER = /<\[([A-Z][A-Z0-9_]*)\]>|\[\[([A-Z][A-Z0-9_]*)\]\]/g;

/** Characters before a wrapped marker that place it in the original text. */
const NESTED_MARKER_CONTEXT = 24;

/**
 * The model's own masked text, which cannot be placed, with a marker it masked again put back:
 * `<[PERSON]>` and `[[PERSON]]` become `[PERSON]`, unless the text held it wrapped at that place.
 */
export function withoutNestedMarkers({ text, cleared }: { text: string; cleared: string }): string {
  if (redactionMarkerRanges(text).length === 0) return cleared;
  let out = "";
  let from = 0;
  for (const match of cleared.matchAll(NESTED_MARKER)) {
    const [nested, a, b] = match;
    const kept = heldWrapped({ text, cleared, nested, at: match.index });
    out += cleared.slice(from, match.index) + (kept ? nested : formatPiiMarker(String(a ?? b)));
    from = match.index + nested.length;
  }
  return out + cleared.slice(from);
}

/** Whether the text held `nested` after the same words the model's text has before it. */
function heldWrapped({
  text,
  cleared,
  nested,
  at,
}: {
  text: string;
  cleared: string;
  nested: string;
  at: number;
}): boolean {
  const before = cleared.slice(Math.max(0, at - NESTED_MARKER_CONTEXT), at);
  const context = before.slice(Math.max(before.lastIndexOf("]"), before.lastIndexOf(">")) + 1);
  if (at === 0) return text.startsWith(nested);
  if (context === "") return text.includes(nested);
  return text.includes(context + nested);
}

/**
 * The answers of a text's sent lines worth keeping (`isKeptLine`): each one
 * wholly inside the sent pieces, with the model's findings that fall in it, cut to it and in its
 * own code points.
 */
function lineAnswersOf({
  text,
  layout,
  held,
  sent,
  field,
}: {
  text: string;
  layout: TextLayout;
  held: readonly HeldLine[];
  sent: readonly PlacedPiece[];
  field: string | undefined;
}): LineAnswer[] {
  if (sent.length === 0) return [];
  const covered = mergeOverlapping(
    sent.map(({ start, end }) => ({ entity_type: "", start, end, score: 0 })),
  );
  const found = sent.flatMap((piece) => piece.findings);
  const isHeld = new Set(held.map(({ start }) => start));
  return layout.segments.flatMap((segment) => {
    if (!isKeptLine({ layout, segment, field }) || isHeld.has(segment.start)) return [];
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
    return [{ text: line, findings: inLine, ...(field === undefined ? {} : { field }) }];
  });
}

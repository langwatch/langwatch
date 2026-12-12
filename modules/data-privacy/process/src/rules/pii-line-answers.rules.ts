/**
 * Strict redaction by lines (ADR-207 decision 16): each text cleared from its sent lines' answers
 * and its held lines, and the answers of its sent lines to keep for a day.
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import { subtractProtectedRanges } from "@langwatch/redaction/pii";

import {
  codeUnitToCodepointConverter,
  mergeOverlapping,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import {
  layoutOf,
  type Range,
  readsAsEscapedJson,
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

/** How long a line's answer is reused: an agent's prompt repeats all day. */
export const PII_LINE_ANSWER_TTL_MS = 24 * 60 * 60_000;

/** A line's answer to keep: its findings in its own code points, as the model gives them. */
export type LineAnswer = Readonly<{ text: string; findings: readonly PresidioFinding[] }>;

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
  return { texts: cleared, findings, lines: agreedLineAnswers(lines) };
}

/**
 * One answer per line text; a line answered twice in a batch with different findings is not kept,
 * so a name the model found only in one of its places is not lost on the next span.
 */
export function agreedLineAnswers(lines: readonly LineAnswer[]): LineAnswer[] {
  const byText = new Map<string, LineAnswer | "conflict">();
  for (const line of lines) {
    const kept = byText.get(line.text);
    if (kept === undefined) byText.set(line.text, line);
    else if (kept !== "conflict" && findingsKeyOf(kept) !== findingsKeyOf(line)) {
      byText.set(line.text, "conflict");
    }
  }
  return [...byText.values()].filter((line) => line !== "conflict");
}

function findingsKeyOf({ findings }: LineAnswer): string {
  return findings.map(({ entity_type, start, end }) => `${entity_type}:${start}:${end}`).join(",");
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

const NESTED_MARKER = /<\[([A-Z][A-Z0-9_]*)\]>|\[\[([A-Z][A-Z0-9_]*)\]\]/g;

/**
 * The model's own masked text, which cannot be placed, with a marker it masked again put back:
 * `<[PERSON]>` and `[[PERSON]]` become `[PERSON]`, past as many of each as the text already held.
 */
export function withoutNestedMarkers({ text, cleared }: { text: string; cleared: string }): string {
  if (redactionMarkerRanges(text).length === 0) return cleared;
  const already = new Map<string, number>();
  for (const [nested] of text.matchAll(NESTED_MARKER)) {
    already.set(nested, (already.get(nested) ?? 0) + 1);
  }
  return cleared.replace(NESTED_MARKER, (nested: string, a?: string, b?: string) => {
    const left = already.get(nested) ?? 0;
    if (left === 0) return formatPiiMarker(String(a ?? b));
    already.set(nested, left - 1);
    return nested;
  });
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

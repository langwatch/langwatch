/**
 * Which lines of a Strict redaction batch are sent (ADR-207 decision 16): runs of lines with no
 * answer kept from the last day, or the text as before lines.
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";

import { mergeOverlapping, type PresidioFinding } from "./pii-analysis.rules.ts";
import {
  layoutOf,
  type Range,
  readsAsEscapedJson,
  type Segment,
  type TextLayout,
} from "./pii-line-layout.rules.ts";
import {
  cutText,
  isBlankText,
  PII_REDACTION_MODEL_PIECE_CHARACTERS,
  piecePlacementOf,
  rebuiltModelMask,
  SPAN_PIECES,
  type SplitPiece,
  textPiecesOf,
} from "./pii-redaction-split.rules.ts";

/** A line cleared from an earlier answer: its findings in the whole text's UTF-16 offsets. */
export type HeldLine = Range & Readonly<{ findings: readonly PresidioFinding[] }>;

/** How a text reaches the model: not at all, as it did before lines (`fresh`), or by lines. */
export type TextPlan =
  | Readonly<{ kind: "blank" }>
  | Readonly<{ kind: "fresh" }>
  | Readonly<{ kind: "lines"; held: readonly HeldLine[] }>;

/** A batch's plan: each text's way and the pieces sent for all of them. */
export type BatchPlan = Readonly<{ texts: readonly TextPlan[]; pieces: readonly SplitPiece[] }>;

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
  keeping = true,
}: {
  texts: readonly string[];
  layouts: readonly TextLayout[];
  /** Per text, per segment of its layout: its earlier answer, if any. */
  held: readonly (readonly (HeldLine | undefined)[])[];
  splitting: boolean;
  /** Whether line answers can be kept; when not, escaped JSON goes whole, as before lines. */
  keeping?: boolean;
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
    const keepsLines = keeping && layout.segments.some(({ kind }) => kind === "cacheable");
    const fresh =
      !heldLines.some(Boolean) &&
      layout.skipped.length === 0 &&
      !(keepsLines && fits && readsAsEscapedJson(text));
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

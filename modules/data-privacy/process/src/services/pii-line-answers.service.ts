/**
 * The model's answers per line, kept for a day and shared by every process (ADR-207 decision 16),
 * a listed field's under its key (decision 17).
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import type { PresidioFinding } from "../rules/pii-analysis.rules.ts";
import { PII_LINE_ANSWER_TTL_MS } from "../rules/pii-line-answers.rules.ts";
import type { Segment, TextLayout } from "../rules/pii-line-layout.rules.ts";
import { findHeldLines, type HeldLine } from "../rules/pii-line-plan.rules.ts";
import type { PieceAnswerScope } from "../rules/pii-piece-answers.rules.ts";
import type { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";

type KeptLines = Parameters<PiiPieceAnswersService["rememberLines"]>[0]["lines"];

export class PiiLineAnswersService {
  private constructor(private readonly pieceAnswers: PiiPieceAnswersService | undefined) {}

  static create({
    pieceAnswers,
  }: {
    pieceAnswers?: PiiPieceAnswersService | undefined;
  }): PiiLineAnswersService {
    return new PiiLineAnswersService(pieceAnswers);
  }

  /**
   * Each text's lines the model answered in the last day (ADR-207 decision 16), per segment of
   * its layout, and whether new answers can be kept: not without a store, a key or a read.
   */
  async heldLines({
    scope,
    texts,
    layouts,
    fields,
  }: {
    scope: PieceAnswerScope;
    texts: readonly string[];
    layouts: readonly TextLayout[];
    /** Per text, its listed field: every line of a field's value is asked, under that field. */
    fields?: readonly (string | undefined)[] | undefined;
  }): Promise<Readonly<{ held: (HeldLine | undefined)[][]; keeping: boolean }>> {
    const held = layouts.map((layout) =>
      layout.segments.map((): HeldLine | undefined => undefined),
    );
    const asked = layouts.flatMap((layout, text) =>
      layout.segments.flatMap((segment, at) =>
        isAsked({ kind: segment.kind, field: fields?.[text] })
          ? [{ text, at, segment, field: fields?.[text] }]
          : [],
      ),
    );
    const keeping = this.pieceAnswers?.keeps ?? false;
    const pieceAnswers = this.pieceAnswers;
    if (!pieceAnswers || !keeping || asked.length === 0) return { held, keeping };
    const groups = byField(asked);
    const recalled = await Promise.all(
      [...groups].map(async ([field, lines]) => ({
        lines,
        answers: await pieceAnswers.recallKept({
          scope: field === undefined ? scope : { ...scope, field },
          texts: lines.map(({ text, segment }) =>
            (texts[text] ?? "").slice(segment.start, segment.end),
          ),
        }),
      })),
    );
    if (recalled.some(({ answers }) => answers === "unavailable")) return { held, keeping: false };
    for (const { lines, answers } of recalled) {
      if (answers !== "unavailable") placeHeld({ held, texts, lines, answers });
    }
    return { held, keeping };
  }

  /** Keeps the newly answered lines, each under its field; a failed write only costs a call. */
  remember({ scope, lines }: { scope: PieceAnswerScope; lines: KeptLines }): void {
    if (lines.length === 0 || !this.pieceAnswers) return;
    for (const [field, kept] of byField(lines)) {
      void this.pieceAnswers.rememberLines({
        scope: field === undefined ? scope : { ...scope, field },
        lines: kept,
        ttlMs: PII_LINE_ANSWER_TTL_MS,
      });
    }
  }
}

/**
 * A line long enough to reuse alone, or any line of a listed field's value: the field's key
 * gives a short value the context a line lacks (ADR-207 decision 17).
 */
/** Each asked line's earlier answer, placed in its text's row of held lines. */
function placeHeld({
  held,
  texts,
  lines,
  answers,
}: {
  held: (HeldLine | undefined)[][];
  texts: readonly string[];
  lines: readonly Readonly<{ text: number; at: number; segment: Segment }>[];
  answers: readonly (Readonly<{ findings: readonly PresidioFinding[] }> | undefined)[];
}): void {
  lines.forEach(({ text, at, segment }, index) => {
    const answer = answers[index];
    const row = held[text];
    if (!answer || !row) return;
    [row[at]] = findHeldLines({ text: texts[text] ?? "", segment, findings: answer.findings });
  });
}

function byField<T extends { field?: string | undefined }>(
  items: readonly T[],
): Map<string | undefined, T[]> {
  const groups = new Map<string | undefined, T[]>();
  for (const item of items) {
    const group = groups.get(item.field);
    if (group) group.push(item);
    else groups.set(item.field, [item]);
  }
  return groups;
}

function isAsked({ kind, field }: { kind: Segment["kind"]; field: string | undefined }): boolean {
  return kind === "cacheable" || (kind === "short" && field !== undefined);
}

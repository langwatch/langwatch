/**
 * The model's answers per line, kept for a day and shared by every process (ADR-207 decision 16).
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { PII_LINE_ANSWER_TTL_MS } from "../rules/pii-line-answers.rules.ts";
import type { TextLayout } from "../rules/pii-line-layout.rules.ts";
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
   * its layout; none where no answer is kept, and none when the answers cannot be read.
   */
  async heldLines({
    scope,
    texts,
    layouts,
  }: {
    scope: PieceAnswerScope;
    texts: readonly string[];
    layouts: readonly TextLayout[];
  }): Promise<(HeldLine | undefined)[][]> {
    const held = layouts.map((layout) =>
      layout.segments.map((): HeldLine | undefined => undefined),
    );
    const asked = layouts.flatMap((layout, text) =>
      layout.segments.flatMap((segment, at) =>
        segment.kind === "cacheable" ? [{ text, at, segment }] : [],
      ),
    );
    if (!this.pieceAnswers || asked.length === 0) return held;
    const recalled = await this.pieceAnswers.recall({
      scope,
      texts: asked.map(({ text, segment }) =>
        (texts[text] ?? "").slice(segment.start, segment.end),
      ),
    });
    asked.forEach(({ text, at, segment }, index) => {
      const answer = recalled[index];
      const row = held[text];
      if (!answer || !row) return;
      [row[at]] = findHeldLines({ text: texts[text] ?? "", segment, findings: answer.findings });
    });
    return held;
  }

  /** Keeps the newly answered lines; a failed write only costs a later call. */
  remember({ scope, lines }: { scope: PieceAnswerScope; lines: KeptLines }): void {
    if (lines.length === 0) return;
    void this.pieceAnswers?.rememberLines({ scope, lines, ttlMs: PII_LINE_ANSWER_TTL_MS });
  }
}

/**
 * The model's answers for the stretches it read, kept a day in Redis as `PiiPieceAnswersService`
 * keeps lines, under a marker of their own: a line's answer never stands for a stretch.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import {
  codepointToCodeUnitConverter,
  codeUnitToCodepointConverter,
  type PresidioFinding,
} from "../rules/pii-analysis.rules.ts";
import { PII_LINE_ANSWER_TTL_MS } from "../rules/pii-line-answers.rules.ts";
import { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";

/** Stands beside the model's name, which every answer's key holds. */
const WINDOW_MARKER = "window";

/** Whose answers they are, and the entities the model was asked for. */
export type WindowAnswerScope = Readonly<{
  projectId: string;
  entities?: readonly string[] | undefined;
}>;

/** Per stretch as it was sent, what the model found in it, in UTF-16 offsets. */
export type WindowAnswers = ReadonlyMap<string, readonly PresidioFinding[]>;

export class PiiWindowAnswersService {
  /** Takes what `PiiPieceAnswersService` takes. */
  static create(
    input: Parameters<typeof PiiPieceAnswersService.create>[0],
  ): PiiWindowAnswersService {
    const model = JSON.stringify([input.model, WINDOW_MARKER]);
    return new PiiWindowAnswersService(PiiPieceAnswersService.create({ ...input, model }));
  }

  private constructor(private readonly answers: PiiPieceAnswersService) {}

  /** The kept answers among `windows`; none when they could not be read. */
  async recall({
    scope,
    windows,
  }: {
    scope: WindowAnswerScope;
    windows: readonly string[];
  }): Promise<WindowAnswers> {
    const kept = await this.answers.recall({ scope: strict(scope), texts: windows });
    return new Map(
      windows.flatMap((window, index) => {
        const answer = kept[index];
        if (!answer) return [];
        const at = codepointToCodeUnitConverter(window);
        return [[window, answer.findings.map((finding) => moved({ finding, at }))] as const];
      }),
    );
  }

  /** Keeps each answer for a day from now; a failed write only means a later call. */
  async keep({
    scope,
    answers,
  }: {
    scope: WindowAnswerScope;
    answers: WindowAnswers;
  }): Promise<void> {
    const lines = [...answers].map(([text, findings]) => {
      const at = codeUnitToCodepointConverter(text);
      return { text, findings: findings.map((finding) => moved({ finding, at })) };
    });
    await this.answers.rememberLines({
      scope: strict(scope),
      lines,
      ttlMs: PII_LINE_ANSWER_TTL_MS,
    });
  }
}

/** Patterns need the Strict level, so its answers are the only ones. */
function strict(scope: WindowAnswerScope): WindowAnswerScope & { piiRedactionLevel: "STRICT" } {
  return { ...scope, piiRedactionLevel: "STRICT" };
}

function moved({
  finding,
  at,
}: {
  finding: PresidioFinding;
  at: (offset: number) => number;
}): PresidioFinding {
  return { ...finding, start: at(finding.start), end: at(finding.end) };
}

import type {
  PiiEvaluationFailure,
  PiiEvaluationOnModelInput,
  PiiModelFinding,
} from "@langwatch/data-privacy-contract";

import {
  assertPiiModelFindings,
  evaluationScopeOf,
  isPiiModelFindings,
} from "../rules/pii-evaluation-on-model.rules.ts";
import {
  type AttemptVerdict,
  attemptVerdictOf,
  failureOutcomeOf,
  SPLIT_RUN_RULES,
} from "../rules/pii-redaction-model.rules.ts";
import type { SplitOutcome } from "../rules/pii-redaction-split-outcome.rules.ts";
import {
  singleEvaluationOf,
  type SplitCall,
  splitEvaluationOf,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";
import type { PiiRedactionModelCallsService } from "./pii-redaction-model-calls.service.ts";
import type { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";

/** One try of a short check: its findings, or why it failed and what that says of the model. */
type EvaluationAttempt =
  | Readonly<{
      kind: "answered";
      findings: readonly PiiModelFinding[];
      anonymized: string | undefined;
      callDurationsMs: number[];
    }>
  | Readonly<{
      kind: "failed";
      reason: PiiEvaluationFailure;
      verdict: AttemptVerdict;
      error?: unknown;
    }>;

/** A cut check: its findings, or why its calls ended, and whether a piece was sent again. */
export type SplitEvaluation = Readonly<{ retried: boolean }> &
  (
    | (Extract<EvaluationAttempt, { kind: "answered" }> & Readonly<{ held?: number }>)
    | Readonly<{
        kind: "failed";
        reason: PiiEvaluationFailure;
        retryOutcome?: PiiEvaluationFailure;
        error?: unknown;
      }>
  );

/**
 * An evaluator or guardrail check's calls on the PII model (ADR-213): one try of a short text,
 * or every call of a cut one.
 */
export class PiiEvaluationAttemptsService {
  static create(input: {
    model: PiiRedactionModelCallsService;
    splitCalls: PiiRedactionSplitCallsService;
    pieceAnswers?: PiiPieceAnswersService | undefined;
  }): PiiEvaluationAttemptsService {
    return new PiiEvaluationAttemptsService(input.model, input.splitCalls, input.pieceAnswers);
  }

  private constructor(
    private readonly model: PiiRedactionModelCallsService,
    private readonly splitCalls: PiiRedactionSplitCallsService,
    private readonly pieceAnswers: PiiPieceAnswersService | undefined,
  ) {}

  /** One try of a single-call check; a call the caller's deadline cuts blames nothing. */
  async single({
    input,
    deadline,
  }: {
    input: PiiEvaluationOnModelInput;
    deadline: AbortSignal;
  }): Promise<EvaluationAttempt> {
    const startedAt = performance.now();
    try {
      const answer = await this.model.answerText({
        text: input.text,
        entities: input.entities,
        minThreshold: input.minThreshold,
        projectId: input.projectId,
        signal: deadline,
      });
      // An answer the caller no longer waits for is not billed, but it shows the model is up.
      if (deadline.aborted) return { kind: "failed", reason: "timeout", verdict: "late" };
      assertPiiModelFindings(answer.findings);
      void this.pieceAnswers?.remember({
        scope: evaluationScopeOf(input),
        answered: [{ text: input.text, answer }],
      });
      return {
        kind: "answered",
        ...singleEvaluationOf({ text: input.text, answer }),
        callDurationsMs: [Math.round(performance.now() - startedAt)],
      };
    } catch (error) {
      if (deadline.aborted)
        return { kind: "failed", reason: "timeout", verdict: "unblamed", error };
      const reason = failureOutcomeOf(error);
      return { kind: "failed", reason, verdict: attemptVerdictOf(reason), error };
    }
  }

  /**
   * A cut check's calls, each waiting for a check slot and for room on the model until the caller's
   * deadline, and retried once by itself. It never waits for an open breaker: the caller is waiting
   * (ADR-207).
   */
  async split({
    input,
    calls,
    deadline,
  }: {
    input: PiiEvaluationOnModelInput;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
  }): Promise<SplitEvaluation> {
    const outcome = await this.splitCalls.run({
      input: {
        texts: [input.text],
        piiRedactionLevel: "STRICT",
        entities: input.entities,
        minThreshold: input.minThreshold,
        projectId: input.projectId,
      },
      calls,
      deadline,
      rules: SPLIT_RUN_RULES.evaluation,
      // As the single call: an answer without a readable list is never a clean text.
      isReadable: (answer) => isPiiModelFindings(answer.findings),
    });
    if (outcome.kind === "failed") return failedSplitEvaluation(outcome);
    const { findings, anonymized } = splitEvaluationOf({
      text: input.text,
      answers: outcome.answers,
    });
    const { callDurationsMs, retried, held } = outcome;
    return {
      kind: "answered",
      findings,
      anonymized,
      callDurationsMs,
      retried,
      ...(held ? { held } : {}),
    };
  }
}

/** A failed cut check; its caller's deadline is a timeout, whatever the check was waiting for. */
function failedSplitEvaluation(
  outcome: Extract<SplitOutcome, { kind: "failed" }>,
): SplitEvaluation {
  const { atDeadline, ...failed } = outcome;
  return atDeadline ? { ...failed, reason: "timeout" } : failed;
}

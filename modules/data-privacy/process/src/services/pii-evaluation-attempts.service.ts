import type {
  PiiEvaluationFailure,
  PiiEvaluationOnModelInput,
  PiiModelFinding,
} from "@langwatch/data-privacy-contract";

import {
  isPiiModelFindings,
  piiModelAnonymizedOf,
  piiModelFindingsOf,
} from "../rules/pii-evaluation-on-model.rules.ts";
import { failureOutcomeOf } from "../rules/pii-redaction-model.rules.ts";
import { type SplitCall, splitEvaluationOf } from "../rules/pii-redaction-split.rules.ts";
import type {
  BreakerAdmission,
  PiiRedactionModelBreakersService,
} from "./pii-redaction-model-breakers.service.ts";
import type { AttemptVerdict } from "./pii-redaction-model-retry.service.ts";
import type { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

/** One try of an evaluator check: its findings, or why it failed and what that says of it. */
export type EvaluationAttempt =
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

/** How a split check's queued calls failed, as the split calls report it. */
type SplitFailure = Readonly<{
  reason: "deadline" | "busy" | "timeout" | "throttled" | "error" | "breaker_open";
  dispatched?: boolean;
  error?: unknown;
}>;

/**
 * One try of an evaluator or guardrail check on the PII model (ADR-213), single or split, and
 * what its failure says of the model for the breaker and the one retry (ADR-207 v6).
 */
export class PiiEvaluationAttemptsService {
  static create(input: {
    model: PresidioRedactionService;
    splitCalls: PiiRedactionSplitCallsService;
    breakers: PiiRedactionModelBreakersService;
  }): PiiEvaluationAttemptsService {
    return new PiiEvaluationAttemptsService(input.model, input.splitCalls, input.breakers);
  }

  private constructor(
    private readonly model: PresidioRedactionService,
    private readonly splitCalls: PiiRedactionSplitCallsService,
    private readonly breakers: PiiRedactionModelBreakersService,
  ) {}

  /** One try of a single-call check; a stop by the caller's deadline blames nothing. */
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
      const findings = piiModelFindingsOf(answer.findings);
      return {
        kind: "answered",
        findings,
        anonymized: piiModelAnonymizedOf({ raw: answer.anonymized, text: input.text, findings }),
        callDurationsMs: [Math.round(performance.now() - startedAt)],
      };
    } catch (error) {
      if (deadline.aborted)
        return { kind: "failed", reason: "timeout", verdict: "unblamed", error };
      const reason = failureOutcomeOf(error);
      const verdict = reason === "error" ? "refusal" : "unavailable";
      return { kind: "failed", reason, verdict, error };
    }
  }

  /**
   * One try of a split check: its calls queued for slots until the caller's deadline, each
   * sending only while the split breaker still admits this try's `admission`.
   */
  async split({
    input,
    calls,
    deadline,
    admission,
  }: {
    input: PiiEvaluationOnModelInput;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
    admission: BreakerAdmission;
  }): Promise<EvaluationAttempt> {
    // A sibling's timeout or throttle after the check ended still opens the breaker.
    const late = { settled: false };
    const onUnavailable = () => {
      if (late.settled) this.breakers.open("split");
    };
    const outcome = await this.splitCalls.runQueued({
      input: {
        texts: [input.text],
        piiRedactionLevel: "STRICT",
        entities: input.entities,
        minThreshold: input.minThreshold,
        projectId: input.projectId,
      },
      calls,
      deadline,
      onUnavailable,
      mayCall: () => this.breakers.stillAdmits({ kind: "split", admission }),
    });
    late.settled = true;
    if (outcome.kind === "failed") return failedSplitEvaluation(outcome);
    // As the single call: an answer without a readable list is never a clean text.
    if (!outcome.answers.every((answer) => isPiiModelFindings(answer.findings))) {
      return { kind: "failed", reason: "error", verdict: "refusal" };
    }
    const { findings, anonymized } = splitEvaluationOf({
      text: input.text,
      answers: outcome.answers,
    });
    return { kind: "answered", findings, anonymized, callDurationsMs: outcome.callDurationsMs };
  }
}

/**
 * A failed split check's try: the caller's deadline or an open breaker blames nothing; a full
 * queue is `untried` only when no call went out, else retrying would send its pieces twice.
 */
function failedSplitEvaluation({ reason, dispatched, error }: SplitFailure): EvaluationAttempt {
  if (reason === "deadline") {
    return { kind: "failed", reason: "timeout", verdict: "unblamed", error };
  }
  if (reason === "breaker_open") return { kind: "failed", reason, verdict: "unblamed", error };
  if (reason === "busy") {
    return { kind: "failed", reason, verdict: dispatched ? "unblamed" : "untried", error };
  }
  return { kind: "failed", reason, verdict: reason === "error" ? "refusal" : "unavailable", error };
}

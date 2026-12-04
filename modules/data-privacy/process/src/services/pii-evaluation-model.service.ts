import {
  PII_MODEL_MAX_TEXT_CHARACTERS,
  type PiiEvaluationAccess,
  type PiiEvaluationFailure,
  type PiiEvaluationOnModel,
  type PiiEvaluationOnModelInput,
  type PiiModelFinding,
  PiiModelPlanRequiredError,
  PiiTextTooLongError,
} from "@langwatch/data-privacy-contract";
import { generate } from "@langwatch/ksuid";

import {
  isPiiModelFindings,
  piiEvaluationRecordKey,
  piiModelAnonymizedOf,
  piiModelFindingsOf,
} from "../rules/pii-evaluation-on-model.rules.ts";
import {
  batchCharactersOf,
  failureName,
  failureOutcomeOf,
  PII_REDACTION_MODEL_USAGE_MESSAGE,
  retryFieldsOf,
} from "../rules/pii-redaction-model.rules.ts";
import {
  planEvaluationText,
  type SplitCall,
  splitEvaluationOf,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import type {
  AttemptVerdict,
  PiiRedactionModelRetryService,
} from "./pii-redaction-model-retry.service.ts";
import type { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import type { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

/** The longest a check may wait for slots and run, whatever the caller's deadline. */
const PII_EVALUATION_DEFAULT_DEADLINE_MS = 5 * 60 * 1000;

/** The line an evaluator check the model did not answer leaves (ADR-213). */
const EVALUATION_FAILED_MESSAGE = "PII evaluation on the PII model failed";

/** An evaluator check's usage line. Counts and ids only: never the text or a finding's value. */
export type PiiEvaluationModelUsage = Readonly<{
  organizationId?: string;
  projectId: string;
  texts?: number;
  characters?: number;
  findings: number;
  outcome: "ok" | PiiEvaluationFailure;
  durationMs: number;
  /** A split check only: how many calls it was planned into. */
  calls?: number;
  /** On an error only: the failure's class name. */
  errorName?: string;
  /** The model was tried once more after a failure (ADR-207 v6); `outcome` is the first try's. */
  retried?: boolean;
  /** When the retry failed too: its own reason. */
  retryOutcome?: PiiEvaluationFailure;
}>;

/** Where an evaluator check's usage line goes: the module's logger, or a recorder in a test. */
type EvaluationLogger = {
  info(fields: PiiEvaluationModelUsage, message: string): void;
  warn(fields: PiiEvaluationModelUsage, message: string): void;
};

/** One evaluator check, as its usage line names it. */
type EvaluationCall = {
  organizationId: string;
  projectId: string;
  texts: number;
  characters: number;
};

/** The model's findings for one evaluator text, and what its calls took, or why there are none. */
type EvaluationAnswer =
  | Readonly<{
      kind: "answered";
      findings: readonly PiiModelFinding[];
      anonymized: string | undefined;
      callDurationsMs: number[];
    }>
  | Extract<PiiEvaluationOnModel, { kind: "failed" }>;

type EvaluationDependencies = {
  model: PresidioRedactionService;
  splitCalls: PiiRedactionSplitCallsService;
  routing: PiiRedactionModelRoutingService;
  breakers: PiiRedactionModelBreakersService;
  retry: PiiRedactionModelRetryService;
  spend: PiiRedactionSpendService;
  metrics: Pick<PiiAnalysisMetricsOtelService, "evaluationFailed">;
  log: EvaluationLogger;
  /** Self-hosted, the model comes with the Enterprise licence; Cloud prices it. */
  selfHosted: boolean;
};

/**
 * An evaluator or guardrail text checked on the PII model (ADR-213), sharing the redaction
 * model's channel, split slots and breakers. Never Presidio: a failure is `failed`.
 */
export class PiiEvaluationModelService {
  static create(input: EvaluationDependencies): PiiEvaluationModelService {
    return new PiiEvaluationModelService(input);
  }

  private readonly model: PresidioRedactionService;
  private readonly splitCalls: PiiRedactionSplitCallsService;
  private readonly routing: PiiRedactionModelRoutingService;
  private readonly breakers: PiiRedactionModelBreakersService;
  private readonly retry: PiiRedactionModelRetryService;
  private readonly spend: PiiRedactionSpendService;
  private readonly metrics: Pick<PiiAnalysisMetricsOtelService, "evaluationFailed">;
  private readonly log: EvaluationLogger;
  private readonly selfHosted: boolean;

  private constructor(input: EvaluationDependencies) {
    this.model = input.model;
    this.splitCalls = input.splitCalls;
    this.routing = input.routing;
    this.breakers = input.breakers;
    this.retry = input.retry;
    this.spend = input.spend;
    this.metrics = input.metrics;
    this.log = input.log;
    this.selfHosted = input.selfHosted;
  }

  /**
   * One evaluator or guardrail text on the model (ADR-213): `PiiModelPlanRequiredError` unless
   * paid, licensed or free-listed, `PiiTextTooLongError` over the limit. Split calls wait until the
   * deadline. Priced as routed when answered; any failure is `failed`, unpriced, no Presidio.
   */
  async evaluate(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel> {
    const { projectId, text } = input;
    const routing = await this.routing.evaluationRoutingOf({ projectId });
    if (routing.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: this.selfHosted });
    }
    if (routing.kind !== "model") {
      return this.#evaluationFailed({ call: { projectId }, reason: routing.kind });
    }
    if (batchCharactersOf([text]) > PII_MODEL_MAX_TEXT_CHARACTERS) {
      throw new PiiTextTooLongError({ maxCharacters: PII_MODEL_MAX_TEXT_CHARACTERS });
    }

    const call: EvaluationCall = {
      organizationId: routing.organizationId,
      projectId,
      texts: 1,
      characters: batchCharactersOf([text]),
    };
    const evaluatorTimeout = AbortSignal.timeout(PII_EVALUATION_DEFAULT_DEADLINE_MS);
    const deadline = input.signal
      ? AbortSignal.any([input.signal, evaluatorTimeout])
      : evaluatorTimeout;
    // Asked before a breaker, so an expired check never takes its one probe.
    if (deadline.aborted) return this.#evaluationFailed({ call, reason: "timeout" });
    const plan = planEvaluationText({ text });
    if (plan.kind === "blank") return { kind: "answered", findings: [], anonymized: text };
    const answered =
      plan.kind === "split"
        ? await this.#evaluateSplit({ input, call, calls: plan.calls, deadline })
        : await this.#evaluateSingle({ input, call, deadline });
    if (answered.kind === "failed") return answered;

    await this.spend.record({
      organizationId: routing.organizationId,
      projectId,
      texts: [text],
      recordKey: piiEvaluationRecordKey(input.requestKey ?? generate("piicheck").toString()),
      callDurationsMs: answered.callDurationsMs,
      priced: routing.priced,
    });
    return { kind: "answered", findings: answered.findings, anonymized: answered.anonymized };
  }

  /** Whether the project's organization can run the PII evaluator, as `evaluate` would route it. */
  async evaluationAccessOf({ projectId }: { projectId: string }): Promise<PiiEvaluationAccess> {
    const routing = await this.routing.evaluationRoutingOf({ projectId });
    switch (routing.kind) {
      case "model":
        return { kind: "available" };
      case "plan_required":
        return { kind: "plan_required", selfHosted: this.selfHosted };
      case "not_configured":
        return { kind: "not_configured" };
      case "routing_error":
        return { kind: "unknown" };
    }
  }

  /** One evaluator text in one call, under the single-call breaker, retried once (ADR-207 v6). */
  async #evaluateSingle({
    input,
    call,
    deadline,
  }: {
    input: PiiEvaluationOnModelInput;
    call: EvaluationCall;
    deadline: AbortSignal;
  }): Promise<EvaluationAnswer> {
    const admission = this.breakers.admit("single");
    if (admission === "refused") return this.#evaluationFailed({ call, reason: "breaker_open" });
    const startedAt = performance.now();
    const tried = await this.retry.once({
      kind: "single",
      admission,
      attempt: () => singleEvaluation({ model: this.model, input, deadline }),
      mayRetry: () => !deadline.aborted,
    });
    const { result } = tried;
    const durationMs = elapsedSince(startedAt);
    const line = { ...call, ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      const failure = tried.retried ? tried.first : result;
      const errorName = failureName(failure.error);
      return this.#evaluationFailed({ call: line, reason: failure.reason, durationMs, errorName });
    }
    const findings = result.findings.length;
    this.log.info(
      { ...line, findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    return result;
  }

  /**
   * One evaluator text over 8,000 characters, cut as a span text is (ADR-207), its calls queued
   * for the process's split slots until the caller's deadline, under the split breaker, and
   * retried once on a model failure or a full queue (v6).
   */
  async #evaluateSplit({
    input,
    call,
    calls,
    deadline,
  }: {
    input: PiiEvaluationOnModelInput;
    call: EvaluationCall;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
  }): Promise<EvaluationAnswer> {
    const spanCall = { ...call, calls: calls.length };
    const admission = this.breakers.admit("split");
    if (admission === "refused") {
      return this.#evaluationFailed({ call: spanCall, reason: "breaker_open" });
    }
    const startedAt = performance.now();
    const tried = await this.retry.once({
      kind: "split",
      admission,
      attempt: () => this.#splitEvaluation({ input, calls, deadline }),
      mayRetry: () => !deadline.aborted,
    });
    const { result } = tried;
    const durationMs = elapsedSince(startedAt);
    const line = { ...spanCall, ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      const failure = tried.retried ? tried.first : result;
      const errorName = failure.error === undefined ? undefined : failureName(failure.error);
      return this.#evaluationFailed({ call: line, reason: failure.reason, durationMs, errorName });
    }
    const findings = result.findings.length;
    this.log.info(
      { ...line, findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    return result;
  }

  /** One try of a split check: its calls queued for slots until the caller's deadline. */
  async #splitEvaluation({
    input,
    calls,
    deadline,
  }: {
    input: PiiEvaluationOnModelInput;
    calls: readonly SplitCall[];
    deadline: AbortSignal;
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

  /** A check the model did not answer: counted and logged by reason, never sent to Presidio. */
  #evaluationFailed({
    call,
    reason,
    durationMs = 0,
    errorName,
  }: {
    call: Partial<EvaluationCall> & {
      projectId: string;
      calls?: number;
      retried?: true;
      retryOutcome?: PiiEvaluationFailure;
    };
    reason: PiiEvaluationFailure;
    durationMs?: number;
    errorName?: string | undefined;
  }): Extract<PiiEvaluationOnModel, { kind: "failed" }> {
    this.metrics.evaluationFailed(reason);
    this.log.warn(
      {
        ...call,
        findings: 0,
        outcome: reason,
        durationMs,
        ...(errorName === undefined ? {} : { errorName }),
      },
      EVALUATION_FAILED_MESSAGE,
    );
    return { kind: "failed", reason };
  }
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

/** One try of an evaluator check: its findings, or why it failed and what that says of it. */
type EvaluationAttempt =
  | Extract<EvaluationAnswer, { kind: "answered" }>
  | Readonly<{
      kind: "failed";
      reason: PiiEvaluationFailure;
      verdict: AttemptVerdict;
      error?: unknown;
    }>;

/** A failed split check's try: the caller's deadline blames nothing, a full queue sent nothing. */
function failedSplitEvaluation(
  outcome: Readonly<{
    reason: "deadline" | "busy" | "timeout" | "throttled" | "error";
    error?: unknown;
  }>,
): EvaluationAttempt {
  const { reason, error } = outcome;
  if (reason === "deadline")
    return { kind: "failed", reason: "timeout", verdict: "unblamed", error };
  if (reason === "busy") return { kind: "failed", reason, verdict: "untried", error };
  return { kind: "failed", reason, verdict: reason === "error" ? "refusal" : "unavailable", error };
}

/** One try of a single-call check; a stop by the caller's deadline blames nothing. */
async function singleEvaluation({
  model,
  input,
  deadline,
}: {
  model: PresidioRedactionService;
  input: PiiEvaluationOnModelInput;
  deadline: AbortSignal;
}): Promise<EvaluationAttempt> {
  const startedAt = performance.now();
  try {
    const answer = await model.answerText({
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
      callDurationsMs: [elapsedSince(startedAt)],
    };
  } catch (error) {
    if (deadline.aborted) return { kind: "failed", reason: "timeout", verdict: "unblamed", error };
    const reason = failureOutcomeOf(error);
    return {
      kind: "failed",
      reason,
      verdict: reason === "error" ? "refusal" : "unavailable",
      error,
    };
  }
}

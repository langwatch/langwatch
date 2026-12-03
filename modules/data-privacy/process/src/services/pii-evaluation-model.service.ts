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
} from "../rules/pii-redaction-model.rules.ts";
import {
  planEvaluationText,
  type SplitCall,
  splitEvaluationOf,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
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
  private readonly spend: PiiRedactionSpendService;
  private readonly metrics: Pick<PiiAnalysisMetricsOtelService, "evaluationFailed">;
  private readonly log: EvaluationLogger;
  private readonly selfHosted: boolean;

  private constructor(input: EvaluationDependencies) {
    this.model = input.model;
    this.splitCalls = input.splitCalls;
    this.routing = input.routing;
    this.breakers = input.breakers;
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

  /** One evaluator text in one call, under the single-call breaker. */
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
    try {
      const answer = await this.model.answerText({
        text: input.text,
        entities: input.entities,
        minThreshold: input.minThreshold,
        projectId: input.projectId,
        signal: deadline,
      });
      const findings = piiModelFindingsOf(answer.findings);
      const durationMs = elapsedSince(startedAt);
      this.breakers.settle({ kind: "single", admission, unavailable: false });
      this.log.info(
        { ...call, findings: findings.length, outcome: "ok", durationMs },
        PII_REDACTION_MODEL_USAGE_MESSAGE,
      );
      return {
        kind: "answered",
        findings,
        anonymized: piiModelAnonymizedOf({ raw: answer.anonymized, text: input.text, findings }),
        callDurationsMs: [durationMs],
      };
    } catch (error) {
      // The caller's deadline says nothing about the model: the breaker stays as it was.
      const callerDeadline = deadline.aborted;
      const reason = callerDeadline ? "timeout" : failureOutcomeOf(error);
      if (!callerDeadline) {
        this.breakers.settle({ kind: "single", admission, unavailable: reason !== "error" });
      }
      return this.#evaluationFailed({
        call,
        reason,
        durationMs: elapsedSince(startedAt),
        errorName: failureName(error),
      });
    }
  }

  /**
   * One evaluator text over 8,000 characters, cut as a span text is (ADR-207), its calls queued
   * for the process's split slots until the caller's deadline, under the split breaker.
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
    const durationMs = elapsedSince(startedAt);
    late.settled = true;
    if (outcome.kind === "failed") {
      // The caller's deadline or a full queue says nothing about the model.
      if (outcome.reason !== "deadline" && outcome.reason !== "busy") {
        const unavailable = outcome.reason !== "error";
        this.breakers.settle({ kind: "split", admission, unavailable });
      }
      return this.#evaluationFailed({
        call: spanCall,
        reason: outcome.reason === "deadline" ? "timeout" : outcome.reason,
        durationMs,
        errorName: outcome.error === undefined ? undefined : failureName(outcome.error),
      });
    }
    this.breakers.settle({ kind: "split", admission, unavailable: false });
    // As the single call: an answer without a readable list is never a clean text.
    if (!outcome.answers.every((answer) => isPiiModelFindings(answer.findings))) {
      return this.#evaluationFailed({ call: spanCall, reason: "error", durationMs });
    }
    const { findings, anonymized } = splitEvaluationOf({
      text: input.text,
      answers: outcome.answers,
    });
    this.log.info(
      { ...spanCall, findings: findings.length, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    return { kind: "answered", findings, anonymized, callDurationsMs: outcome.callDurationsMs };
  }

  /** A check the model did not answer: counted and logged by reason, never sent to Presidio. */
  #evaluationFailed({
    call,
    reason,
    durationMs = 0,
    errorName,
  }: {
    call: Partial<EvaluationCall> & { projectId: string; calls?: number };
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

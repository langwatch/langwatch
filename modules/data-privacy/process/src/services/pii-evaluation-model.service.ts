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
  evaluationScopeOf,
  piiEvaluationRecordKey,
} from "../rules/pii-evaluation-on-model.rules.ts";
import { withNationalIdFindings } from "../rules/pii-national-id-findings.rules.ts";
import {
  batchCharactersOf,
  failureName,
  PII_REDACTION_MODEL_USAGE_MESSAGE,
  retryFieldsOf,
  SINGLE_CALL_RULES,
  splitRetryFieldsOf,
} from "../rules/pii-redaction-model.rules.ts";
import { usageSizesOf } from "../rules/pii-redaction-outcome.rules.ts";
import { piiRedactionPriceNanoUsd } from "../rules/pii-redaction-spend.rules.ts";
import {
  isBlankText,
  planEvaluationText,
  singleEvaluationOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import { PiiEvaluationAttemptsService } from "./pii-evaluation-attempts.service.ts";
import type { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";
import type { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import type { PiiRedactionModelRetryService } from "./pii-redaction-model-retry.service.ts";
import type { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import type { PiiRedactionTallySizes } from "./pii-redaction-outcome-tally.service.ts";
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
  /** Calls answered from earlier piece answers and not sent (ADR-213 v3). */
  heldCalls?: number;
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
      /** How the answer is tallied: `held` when no call was made, with the line's sizes. */
      tally?: Readonly<{ outcome: "ok" | "held"; sizes: PiiRedactionTallySizes }>;
    }>
  | Extract<PiiEvaluationOnModel, { kind: "failed" }>;

/** Which use a check is counted under for staff: a guardrail stands apart from an evaluator. */
function useOf({ guardrail }: PiiEvaluationOnModelInput): "guardrail" | "evaluator" {
  return guardrail ? "guardrail" : "evaluator";
}

/** How a check is routed: on the model, or why not. */
type EvaluationRouting = Awaited<
  ReturnType<PiiRedactionModelRoutingService["evaluationRoutingOf"]>
>;

type EvaluationDependencies = {
  model: PresidioRedactionService;
  splitCalls: PiiRedactionSplitCallsService;
  routing: PiiRedactionModelRoutingService;
  breakers: PiiRedactionModelBreakersService;
  retry: PiiRedactionModelRetryService;
  spend: PiiRedactionSpendService;
  metrics: Pick<PiiAnalysisMetricsOtelService, "evaluationFailed" | "evaluationTallied">;
  log: EvaluationLogger;
  /** Self-hosted, the model comes with the Enterprise licence; Cloud prices it. */
  selfHosted: boolean;
  /** Earlier answers of pieces, reused instead of a call (ADR-213 v3). */
  pieceAnswers?: PiiPieceAnswersService | undefined;
};

/**
 * An evaluator or guardrail text checked on the PII model (ADR-213), over the redaction model's
 * channel; a cut text has slots and a breaker of its own. Never Presidio: a failure is `failed`.
 */
export class PiiEvaluationModelService {
  static create(input: EvaluationDependencies): PiiEvaluationModelService {
    return new PiiEvaluationModelService(input);
  }

  /** One try of a check, single or split, on the model. */
  private readonly attempts: PiiEvaluationAttemptsService;
  private readonly splitCalls: PiiRedactionSplitCallsService;
  private readonly routing: PiiRedactionModelRoutingService;
  private readonly breakers: PiiRedactionModelBreakersService;
  private readonly retry: PiiRedactionModelRetryService;
  private readonly spend: PiiRedactionSpendService;
  private readonly metrics: Pick<
    PiiAnalysisMetricsOtelService,
    "evaluationFailed" | "evaluationTallied"
  >;
  private readonly log: EvaluationLogger;
  private readonly selfHosted: boolean;
  private readonly pieceAnswers: PiiPieceAnswersService | undefined;

  private constructor(input: EvaluationDependencies) {
    this.attempts = PiiEvaluationAttemptsService.create(input);
    this.splitCalls = input.splitCalls;
    this.routing = input.routing;
    this.breakers = input.breakers;
    this.retry = input.retry;
    this.spend = input.spend;
    this.metrics = input.metrics;
    this.log = input.log;
    this.selfHosted = input.selfHosted;
    this.pieceAnswers = input.pieceAnswers;
  }

  /**
   * One evaluator or guardrail text on the model (ADR-213): `not_paid` without a payer,
   * `PiiModelPlanRequiredError` without a plan or licence, `PiiTextTooLongError` over the limit.
   * Pieces may wait until the deadline. Priced as routed; a failure is unpriced, never Presidio.
   */
  async evaluate(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel> {
    const { projectId, text } = input;
    const deadline = deadlineOf(input);
    // A caller who stops while routing is read does not wait for it.
    const routing = await untilAborted({
      pending: this.routing.evaluationRoutingOf({ projectId }),
      signal: deadline,
    });
    if (routing === "aborted")
      return this.#evaluationFailed({ input, call: { projectId }, reason: "timeout" });
    if (routing.kind === "plan_required") throw this.#planRequired({ input, routing });
    if (routing.kind === "not_paid") return this.#notPaid({ input, routing });
    if (routing.kind !== "model") {
      return this.#evaluationFailed({ input, call: { projectId }, reason: routing.kind });
    }
    // Asked before the limit: whitespace the model would trim is no text, however long.
    if (isBlankText(text)) return { kind: "answered", findings: [], anonymized: text, priceUsd: 0 };
    if (batchCharactersOf([text]) > PII_MODEL_MAX_TEXT_CHARACTERS) {
      throw new PiiTextTooLongError({ maxCharacters: PII_MODEL_MAX_TEXT_CHARACTERS });
    }

    const call: EvaluationCall = {
      organizationId: routing.organizationId,
      projectId,
      texts: 1,
      characters: batchCharactersOf([text]),
    };
    // Asked before a breaker, so an expired check never takes its one probe.
    if (deadline.aborted)
      return this.#evaluationFailed({ input, call: { ...call, calls: 0 }, reason: "timeout" });
    const plan = planEvaluationText({ text, splitting: this.splitCalls.canSplit() });
    const answered =
      plan.kind === "split"
        ? await this.#evaluateSplit({ input, call, calls: plan.calls, deadline })
        : await this.#evaluateSingle({ input, call, deadline });
    if (answered.kind === "failed") return answered;
    // Earlier answers read past the deadline are late too: a timeout, unbilled.
    if (deadline.aborted) {
      const calls = answered.tally?.sizes.calls ?? 0;
      return this.#evaluationFailed({ input, call: { ...call, calls }, reason: "timeout" });
    }
    if (answered.tally) {
      const { outcome, sizes } = answered.tally;
      this.metrics.evaluationTallied({
        organizationId: routing.organizationId,
        use: useOf(input),
        outcome,
        sizes,
      });
    }

    const { billed } = await this.spend.record({
      organizationId: routing.organizationId,
      projectId,
      texts: [text],
      recordKey: piiEvaluationRecordKey(input.requestKey ?? generate("piicheck").toString()),
      callDurationsMs: answered.callDurationsMs,
      priced: routing.priced,
      use: useOf(input),
      onlineEvaluation: input.onlineEvaluation,
    });
    const priceNanoUsd = piiRedactionPriceNanoUsd({
      characters: call.characters,
      free: !routing.priced,
    });
    // The model may not know a national ID that its check digit proves; Strict's floor does.
    const merged = withNationalIdFindings({
      text,
      entities: input.entities,
      findings: answered.findings,
      anonymized: answered.anonymized,
    });
    return {
      kind: "answered",
      ...merged,
      ...((billed || priceNanoUsd === 0) && { priceUsd: priceNanoUsd / 1_000_000_000 }),
    };
  }

  /** Whether the project's organization can run the PII evaluator, as `evaluate` would route it. */
  async evaluationAccessOf({ projectId }: { projectId: string }): Promise<PiiEvaluationAccess> {
    const routing = await this.routing.evaluationRoutingOf({ projectId });
    switch (routing.kind) {
      case "model":
        return { kind: "available" };
      case "not_paid":
        return { kind: "not_paid", reason: routing.reason };
      case "plan_required":
        return { kind: "plan_required", selfHosted: this.selfHosted };
      case "not_configured":
        return { kind: "not_configured" };
      case "routing_error":
        return { kind: "unknown" };
    }
  }

  /** One evaluator text in one call, under the single-call breaker (ADR-207 decision 15). */
  async #evaluateSingle({
    input,
    call,
    deadline,
  }: {
    input: PiiEvaluationOnModelInput;
    call: EvaluationCall;
    deadline: AbortSignal;
  }): Promise<EvaluationAnswer> {
    const held = await this.#heldSingle(input);
    if (held?.kind === "answered" && !deadline.aborted) {
      this.log.info(
        { ...call, heldCalls: 1, findings: held.findings.length, outcome: "ok", durationMs: 0 },
        PII_REDACTION_MODEL_USAGE_MESSAGE,
      );
      const sizes = usageSizesOf({ line: { ...call, calls: 0, heldCalls: 1 }, outcome: "held" });
      return { ...held, tally: { outcome: "held", sizes } };
    }
    if (deadline.aborted)
      return this.#evaluationFailed({ input, call: { ...call, calls: 0 }, reason: "timeout" });
    const admission = this.breakers.admit("single");
    if (admission === "refused")
      return this.#evaluationFailed({ input, call, reason: "breaker_open" });
    const startedAt = performance.now();
    const tried = await this.retry.run({
      kind: "single",
      admission,
      rules: SINGLE_CALL_RULES.evaluation,
      attempt: () => this.attempts.single({ input, deadline }),
      signal: deadline,
    });
    const { result } = tried;
    const durationMs = elapsedSince(startedAt);
    const line = { ...call, ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      const failure = tried.retried ? tried.first : result;
      const errorName = failure.error === undefined ? undefined : failureName(failure.error);
      // Past the caller's deadline the check is late, whatever its calls failed with.
      const reason = deadline.aborted ? "timeout" : failure.reason;
      return this.#evaluationFailed({ input, call: line, reason, durationMs, errorName });
    }
    const findings = result.findings.length;
    this.log.info(
      { ...line, findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    return { ...result, tally: { outcome: "ok", sizes: usageSizesOf({ line, outcome: "ok" }) } };
  }

  /**
   * One evaluator text too long for one call, cut as a span text is (ADR-207) into smaller pieces,
   * its calls queued for the checks' slots until the caller's deadline, under their breaker.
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
    const startedAt = performance.now();
    const result = await this.attempts.split({ input, calls, deadline });
    const durationMs = elapsedSince(startedAt);
    const line = {
      ...call,
      calls: calls.length,
      ...splitRetryFieldsOf(result),
    };
    if (result.kind === "failed") {
      const errorName = result.error === undefined ? undefined : failureName(result.error);
      return this.#evaluationFailed({
        input,
        call: line,
        reason: result.reason,
        durationMs,
        errorName,
      });
    }
    // Answered, held pieces included, only after the deadline: late, so logged as a timeout only.
    if (deadline.aborted)
      return this.#evaluationFailed({ input, call: line, reason: "timeout", durationMs });
    const findings = result.findings.length;
    this.log.info(
      { ...line, findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    return { ...result, tally: { outcome: "ok", sizes: usageSizesOf({ line, outcome: "ok" }) } };
  }

  /** A short check's earlier answer, read before any breaker, as the call would have answered. */
  async #heldSingle(input: PiiEvaluationOnModelInput): Promise<EvaluationAnswer | undefined> {
    if (!this.pieceAnswers) return undefined;
    const [answer] = await this.pieceAnswers.recall({
      scope: evaluationScopeOf(input),
      texts: [input.text],
    });
    if (!answer) return undefined;
    return {
      kind: "answered",
      ...singleEvaluationOf({ text: input.text, answer }),
      callDurationsMs: [],
    };
  }

  /** A check refused for want of a payer: counted under its use, never sent to the model. */
  #notPaid({
    input,
    routing: { organizationId, reason },
  }: {
    input: PiiEvaluationOnModelInput;
    routing: Extract<EvaluationRouting, { kind: "not_paid" }>;
  }): Extract<PiiEvaluationOnModel, { kind: "not_paid" }> {
    this.#tallyRefusal({ input, organizationId, outcome: reason });
    return { kind: "not_paid", reason };
  }

  /** Counted too: the use of an organization whose checks were only ever refused. */
  #planRequired({
    input,
    routing: { kind: outcome, organizationId },
  }: {
    input: PiiEvaluationOnModelInput;
    routing: Extract<EvaluationRouting, { kind: "plan_required" }>;
  }): PiiModelPlanRequiredError {
    this.#tallyRefusal({ input, organizationId, outcome });
    return new PiiModelPlanRequiredError({ selfHosted: this.selfHosted });
  }

  #tallyRefusal({
    input,
    organizationId,
    outcome,
  }: {
    input: PiiEvaluationOnModelInput;
    organizationId: string;
    outcome: string;
  }): void {
    const line = { texts: 1, characters: batchCharactersOf([input.text]) };
    const sizes = usageSizesOf({ line, outcome });
    this.metrics.evaluationTallied({ organizationId, use: useOf(input), outcome, sizes });
  }

  /** A check the model did not answer: counted and logged by reason, never sent to Presidio. */
  #evaluationFailed({
    input,
    call,
    reason,
    durationMs = 0,
    errorName,
  }: {
    input: PiiEvaluationOnModelInput;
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
    if (call.organizationId !== undefined) {
      const sizes = usageSizesOf({ line: call, outcome: reason });
      this.metrics.evaluationTallied({
        organizationId: call.organizationId,
        use: useOf(input),
        outcome: reason,
        sizes,
      });
    }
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

/** The caller's deadline, or the longest a check may take when that comes first. */
function deadlineOf({ signal }: PiiEvaluationOnModelInput): AbortSignal {
  const longest = AbortSignal.timeout(PII_EVALUATION_DEFAULT_DEADLINE_MS);
  return signal ? AbortSignal.any([signal, longest]) : longest;
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

/** `pending`, or `aborted` as soon as `signal` aborts, whichever comes first. */
function untilAborted<T>({
  pending,
  signal,
}: {
  pending: Promise<T>;
  signal: AbortSignal;
}): Promise<T | "aborted"> {
  if (signal.aborted) return Promise.resolve("aborted");
  let onAbort = () => undefined as void;
  const aborted = new Promise<"aborted">((resolve) => {
    onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() =>
    signal.removeEventListener("abort", onAbort),
  );
}

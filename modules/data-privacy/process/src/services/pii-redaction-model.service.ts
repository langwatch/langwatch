import type {
  PiiEvaluationAccess,
  PiiEvaluationOnModel,
  PiiEvaluationOnModelInput,
} from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ConcurrencyLimiter } from "@langwatch/limiter";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import { piiModelEntitiesFor } from "../rules/pii-analysis.rules.ts";
import {
  batchCharactersOf,
  failureName,
  failureOutcomeOf,
  narrowedToPending,
  PII_MODEL_REDACTION_FAILED_EVENT,
  PII_REDACTION_MODEL_USAGE_MESSAGE,
  PII_REDACTION_STEP_DEADLINE_MS,
  type PiiModelRedactionFailure,
  piiModelRedactionFailure,
} from "../rules/pii-redaction-model.rules.ts";
import {
  clearSplitSpan,
  isPlaceablePiece,
  pieceTextOf,
  planSpan,
  type SplitCall,
  splitFindingsCount,
} from "../rules/pii-redaction-split.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import {
  type PiiEvaluationModelUsage,
  PiiEvaluationModelService,
} from "./pii-evaluation-model.service.ts";
import type { PiiModelExchangeService } from "./pii-model-exchange.service.ts";
import { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import { PiiRedactionRepeatsService } from "./pii-redaction-repeats.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/** The message of the error line a failed redaction step leaves (ADR-211). */
const REDACTION_FAILED_MESSAGE = "PII redaction on the PII model failed; the event is retried";

/** One error line per reason and organization per minute, with the failures it stands for. */
const FAILURE_LOG_INTERVAL_MS = 60_000;

/** A routing read that failed. */
type RoutingWarning = { projectId: string; reason: string };

/** Where usage, warnings and failure lines go: the module's logger, or a recorder in a test. */
type UsageLogger = {
  info(fields: PiiRedactionModelUsage | PiiEvaluationModelUsage, message: string): void;
  warn(
    fields: PiiRedactionModelUsage | PiiEvaluationModelUsage | RoutingWarning,
    message: string,
  ): void;
  error(fields: PiiRedactionModelFailureLine | PiiEvaluationModelUsage, message: string): void;
};

/**
 * The one usage line a batch sent to the model leaves. Counts and ids only: never a text,
 * never a finding's value, never an error message (it may quote the text).
 */
export type PiiRedactionModelUsage = Readonly<{
  organizationId?: string;
  projectId?: string;
  texts: number;
  characters: number;
  findings: number;
  /** `held`: every text was cleared from an earlier answer, so nothing was sent. */
  outcome: "ok" | "held" | PiiModelRedactionFailure;
  durationMs: number;
  /** Texts cleared from an earlier answer and not sent (ADR-207 decision 14). */
  held?: number;
  /** A split batch only (ADR-207): how many calls it was planned into. */
  calls?: number;
  /** On an error only: the failure's class name. */
  errorName?: string;
}>;

/** A failed redaction step's error line: its usage, the stable event and the failures since. */
export type PiiRedactionModelFailureLine = PiiRedactionModelUsage &
  Readonly<{ event: typeof PII_MODEL_REDACTION_FAILED_EVENT; failures: number }>;

/** What the service counts: its failures and the texts it did not send again. */
type ModelMetrics = Pick<
  PiiAnalysisMetricsOtelService,
  "redactionFailed" | "modelRepeatsHeld" | "evaluationFailed"
>;

/** One Strict (or custom) batch, as the redaction pass hands it to the model. */
type ModelClearInput = {
  texts: readonly string[];
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  /** The record's trace and span, when it has them; its spend request id is derived from it. */
  recordKey?: string | undefined;
  /** The whole batch, when only part of it is sent: price and request id stay the batch's. */
  batchTexts?: readonly string[] | undefined;
};

/** A batch's identity on its usage line. */
type UsageCall = Omit<PiiRedactionModelUsage, "findings" | "outcome" | "durationMs">;

/** A routed batch on its way to the model. */
type RoutedBatch = {
  input: ModelClearInput;
  organizationId: string;
  priced: boolean;
  projectId: string;
  call: UsageCall;
  deadline: AbortSignal;
};

/**
 * The PII redaction model: the only detector a Strict or custom batch has. A batch the model
 * cannot answer (refused, unavailable, failed) throws, so the redaction step fails and its queue
 * retries it; it is never answered with unredacted text or by another detector.
 */
export class PiiRedactionModelService {
  static create(input: {
    model: PiiModelExchangeService;
    /** The process's split call slots; one per process, six by default (ADR-207 decision 9, v4). */
    splitSlots?: ConcurrencyLimiter | undefined;
    featureFlags: FeatureFlagApi;
    /** Whether an organization admin accepted the model's price, which Cloud needs (ADR-201). */
    organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
    scopes: DataPrivacyProjectScopeService;
    /** Self-hosted, the model comes with the Enterprise license; Cloud prices it. */
    selfHosted: boolean;
    entitlements: Pick<EntitlementApi, "getActivePlan">;
    spend: PiiRedactionSpendService;
    metrics: ModelMetrics;
    log?: UsageLogger;
    now?: () => number;
  }): PiiRedactionModelService {
    return new PiiRedactionModelService({
      ...input,
      log: input.log ?? logger,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  /** The model's breakers, per process, shared with evaluator checks. */
  private readonly breakers: PiiRedactionModelBreakersService;
  /** Evaluator and guardrail checks on the same model (ADR-211). */
  private readonly evaluation: PiiEvaluationModelService;
  private readonly model: PiiModelExchangeService;
  /** The model's split calls over the process's split slots (ADR-207). */
  private readonly splitCalls: PiiRedactionSplitCallsService;
  /** Whether each project's batches may reach the model, priced or not. */
  private readonly routing: PiiRedactionModelRoutingService;
  /** Long texts this process cleared lately, so a repeated one is not sent again. */
  private readonly repeats: PiiRedactionRepeatsService;
  private readonly spend: PiiRedactionSpendService;
  private readonly metrics: ModelMetrics;
  private readonly log: UsageLogger;
  private readonly now: () => number;
  /** Per reason and organization: when its last failure line went out, and the failures since. */
  readonly #failureLines = new Map<string, { loggedAt: number; failures: number }>();

  private constructor(input: {
    model: PiiModelExchangeService;
    splitSlots?: ConcurrencyLimiter | undefined;
    featureFlags: FeatureFlagApi;
    organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
    scopes: DataPrivacyProjectScopeService;
    selfHosted: boolean;
    entitlements: Pick<EntitlementApi, "getActivePlan">;
    spend: PiiRedactionSpendService;
    metrics: ModelMetrics;
    log: UsageLogger;
    now: () => number;
  }) {
    this.model = input.model;
    this.splitCalls = PiiRedactionSplitCallsService.create({
      model: input.model,
      slots: input.splitSlots,
    });
    this.routing = PiiRedactionModelRoutingService.create(input);
    this.repeats = PiiRedactionRepeatsService.create({ now: input.now });
    this.spend = input.spend;
    this.metrics = input.metrics;
    this.log = input.log;
    this.now = input.now;
    this.breakers = PiiRedactionModelBreakersService.create({ now: input.now });
    this.evaluation = PiiEvaluationModelService.create({
      model: input.model,
      splitCalls: this.splitCalls,
      routing: this.routing,
      breakers: this.breakers,
      spend: input.spend,
      metrics: input.metrics,
      log: input.log,
      selfHosted: input.selfHosted,
    });
  }

  /** Whether this deployment names a model at all. */
  isConfigured(): Promise<boolean> {
    return this.model.isConfigured();
  }

  /**
   * The model's clearing of one batch: one text per input, or null where the model left it as
   * it was. Throws a `PiiModelRedactionFailed` error when the model cannot answer it, so the
   * redaction step fails and is retried; the failure is counted and logged at error.
   */
  async clear(input: ModelClearInput): Promise<(string | null)[]> {
    if (input.texts.length === 0) return [];
    const usage = { texts: input.texts.length, characters: batchCharactersOf(input.texts) };
    const projectId = input.projectId;
    if (!projectId) throw this.#failed({ call: usage, reason: "no_project" });
    const routing = await this.routing.routingOf({ projectId });
    if (routing.kind === "refused") {
      const organizationId = routing.organizationId;
      const call = { ...usage, projectId, ...(organizationId ? { organizationId } : {}) };
      throw this.#failed({ call, reason: routing.reason });
    }

    const { organizationId, priced } = routing;
    const call = { ...usage, organizationId, projectId };
    const scope = {
      organizationId,
      piiRedactionLevel: "STRICT" as const,
      // Keyed on the entities in force: none given means every strict one, never "none".
      entities: piiModelEntitiesFor(input.entities),
      spareNamesAndPlaces: input.spareNamesAndPlaces,
    };
    const recall = this.repeats.recall({ scope, texts: input.texts });
    const sent = narrowedToPending({ input, pending: recall.pending });
    const held = input.texts.length - sent.texts.length || undefined;
    if (sent.texts.length === 0) {
      // Every text is held: priced as the batch, with no call of ours to cost.
      this.metrics.modelRepeatsHeld(input.texts.length);
      this.log.info(
        { ...call, held, findings: 0, outcome: "held", durationMs: 0 },
        PII_REDACTION_MODEL_USAGE_MESSAGE,
      );
      await this.spend.record({
        organizationId,
        projectId,
        texts: input.texts,
        recordKey: input.recordKey,
        callDurationsMs: [],
        priced,
      });
      return recall.merge([]);
    }
    const plan = planSpan({ texts: sent.texts });
    const batch: RoutedBatch = {
      input: sent,
      organizationId,
      priced,
      projectId,
      call: { ...call, texts: sent.texts.length, characters: batchCharactersOf(sent.texts), held },
      deadline: AbortSignal.timeout(PII_REDACTION_STEP_DEADLINE_MS),
    };
    const cleared =
      plan.kind === "split"
        ? await this.#clearSplit({ batch, calls: plan.calls })
        : await this.#clearSingle(batch);
    this.metrics.modelRepeatsHeld(input.texts.length - sent.texts.length);
    const sentScope = { ...scope, spareNamesAndPlaces: sent.spareNamesAndPlaces };
    this.repeats.remember({ scope: sentScope, texts: sent.texts, cleared });
    return recall.merge(cleared);
  }

  /** One evaluator or guardrail text on the model (ADR-211); see `PiiEvaluationModelService`. */
  evaluate(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel> {
    return this.evaluation.evaluate(input);
  }

  /** Whether the project's organization can run the PII evaluator, as `evaluate` would route it. */
  evaluationAccessOf(input: { projectId: string }): Promise<PiiEvaluationAccess> {
    return this.evaluation.evaluationAccessOf(input);
  }

  /** A batch of 8,000 characters or less in one call, under the single-call breaker. */
  async #clearSingle(batch: RoutedBatch): Promise<(string | null)[]> {
    const { input, call, deadline } = batch;
    const admission = this.breakers.admit("single");
    if (admission === "refused") throw this.#failed({ call, reason: "breaker_open" });

    const startedAt = performance.now();
    let answered: { cleared: (string | null)[]; findings: number };
    try {
      answered = await this.model.clearCounting({ ...input, signal: deadline });
    } catch (error) {
      // The step's own deadline says nothing about the model: the breaker stays as it was.
      const reason = deadline.aborted ? "timeout" : failureOutcomeOf(error);
      if (!deadline.aborted) {
        this.breakers.settle({ kind: "single", admission, unavailable: reason !== "error" });
      }
      throw this.#failed({ call, reason, durationMs: elapsedSince(startedAt), cause: error });
    }
    const durationMs = elapsedSince(startedAt);
    this.breakers.settle({ kind: "single", admission, unavailable: false });
    if (answered.cleared.length !== input.texts.length) {
      throw this.#failed({ call, reason: "error", durationMs });
    }
    this.log.info(
      { ...call, findings: answered.findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    await this.#recordSpend({ batch, callDurationsMs: [durationMs] });
    return answered.cleared;
  }

  /**
   * A long batch through split calls to the model (ADR-207), each waiting in the process's slot
   * queue until the step's deadline, under the split breaker. The first failure fails the batch.
   */
  async #clearSplit({
    batch,
    calls,
  }: {
    batch: RoutedBatch;
    calls: readonly SplitCall[];
  }): Promise<(string | null)[]> {
    const { input, deadline } = batch;
    const call = { ...batch.call, calls: calls.length };
    const placeable = calls
      .flatMap((c) => c.pieces)
      .filter((piece) => !piece.whole)
      .every((p) => isPlaceablePiece(pieceTextOf({ texts: input.texts, piece: p })));
    if (!placeable) throw this.#failed({ call, reason: "unplaceable" });
    const admission = this.breakers.admit("split");
    if (admission === "refused") throw this.#failed({ call, reason: "breaker_open" });

    const startedAt = performance.now();
    // A sibling's timeout or throttle after the batch ended still opens the breaker.
    const late = { settled: false };
    const onUnavailable = () => {
      if (late.settled) this.breakers.open("split");
    };
    const outcome = await this.splitCalls.runQueued({ input, calls, deadline, onUnavailable });
    const durationMs = elapsedSince(startedAt);
    late.settled = true;
    if (outcome.kind === "failed") {
      if (outcome.reason !== "deadline") {
        const unavailable = outcome.reason === "timeout" || outcome.reason === "throttled";
        this.breakers.settle({ kind: "split", admission, unavailable });
      }
      const reason = outcome.reason === "deadline" ? "timeout" : outcome.reason;
      throw this.#failed({ call, reason, durationMs, cause: outcome.error });
    }
    this.breakers.settle({ kind: "split", admission, unavailable: false });
    const cleared = clearSplitSpan({
      texts: input.texts,
      answers: outcome.answers,
      spareNamesAndPlaces: input.spareNamesAndPlaces,
    });
    if (cleared === "unplaceable") throw this.#failed({ call, reason: "unplaceable", durationMs });
    const findings = splitFindingsCount({ texts: input.texts, answers: outcome.answers });
    this.log.info(
      { ...call, findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    await this.#recordSpend({ batch, callDurationsMs: outcome.callDurationsMs });
    return cleared;
  }

  /** The answered batch's priced fact, priced as it was routed. */
  #recordSpend({
    batch,
    callDurationsMs,
  }: {
    batch: RoutedBatch;
    callDurationsMs: number[];
  }): Promise<void> {
    return this.spend.record({
      organizationId: batch.organizationId,
      projectId: batch.projectId,
      texts: batch.input.batchTexts ?? batch.input.texts,
      recordKey: batch.input.recordKey,
      callDurationsMs,
      priced: batch.priced,
    });
  }

  /**
   * A batch the model did not answer: counted every time, logged at error with the stable event
   * at the first failure of a reason and organization, then once a minute, and returned to throw.
   */
  #failed({
    call,
    reason,
    durationMs = 0,
    cause,
  }: {
    call: UsageCall;
    reason: PiiModelRedactionFailure;
    durationMs?: number;
    cause?: unknown;
  }): Error {
    this.metrics.redactionFailed(reason);
    const key = `${reason}:${call.organizationId ?? call.projectId ?? ""}`;
    const now = this.now();
    const line = this.#failureLines.get(key);
    if (line && now - line.loggedAt < FAILURE_LOG_INTERVAL_MS) {
      line.failures += 1;
    } else {
      this.#failureLines.set(key, { loggedAt: now, failures: 0 });
      this.log.error(
        {
          ...call,
          event: PII_MODEL_REDACTION_FAILED_EVENT,
          failures: (line?.failures ?? 0) + 1,
          findings: 0,
          outcome: reason,
          durationMs,
          ...(cause === undefined ? {} : { errorName: failureName(cause) }),
        },
        REDACTION_FAILED_MESSAGE,
      );
    }
    // The cause stays out: a refusal's message may quote the analysed text.
    return piiModelRedactionFailure({ reason });
  }
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

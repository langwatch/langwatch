import type {
  PiiEvaluationAccess,
  PiiEvaluationOnModel,
  PiiEvaluationOnModelInput,
  PiiLevel,
} from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ConcurrencyLimiter } from "@langwatch/limiter";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { presidioEntitiesFor } from "../rules/pii-analysis.rules.ts";
import {
  batchCharactersOf,
  failureName,
  narrowedToPending,
  PII_REDACTION_MODEL_SPLIT_FLAG,
  PII_REDACTION_MODEL_USAGE_MESSAGE,
  retryFieldsOf,
} from "../rules/pii-redaction-model.rules.ts";
import {
  clearSplitSpan,
  isTooLongForModel,
  isPlaceablePiece,
  pieceTextOf,
  planSpan,
  type SplitCall,
  splitFindingsCount,
} from "../rules/pii-redaction-split.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type {
  PiiModelMetrics,
  PiiRedactionModelFallbackReason,
} from "./pii-analysis-metrics-otel.service.ts";
import {
  type PiiEvaluationModelUsage,
  PiiEvaluationModelService,
} from "./pii-evaluation-model.service.ts";
import { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import { PiiRedactionModelRetryService } from "./pii-redaction-model-retry.service.ts";
import { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import { PiiRedactionRepeatsService } from "./pii-redaction-repeats.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/** A routing read that failed, so the batch took the safe path. */
type RoutingWarning = { projectId: string; reason: string };

/** Where the usage line and routing warnings go: the module's logger, or a recorder in a test. */
type UsageLogger = {
  info(fields: PiiRedactionModelUsage | PiiEvaluationModelUsage, message: string): void;
  warn(
    fields: PiiRedactionModelUsage | PiiEvaluationModelUsage | RoutingWarning,
    message: string,
  ): void;
};

/**
 * The one usage line a batch routed to the model leaves. Counts and ids only: never a text,
 * never a finding's value, never an error message (it may quote the text).
 */
export type PiiRedactionModelUsage = Readonly<{
  organizationId: string;
  projectId: string;
  texts: number;
  characters: number;
  findings: number;
  /** `held`: every text was cleared from an earlier answer, so nothing was sent. */
  outcome: "ok" | "held" | PiiRedactionModelFallbackReason;
  durationMs: number;
  /** Texts cleared from an earlier answer and not sent (ADR-207 decision 14). */
  held?: number;
  /** A split span only (ADR-207): how many calls it was planned into, sent or not. */
  calls?: number;
  /** On an error only: the failure's class name. */
  errorName?: string;
  /** The model was tried once more after a failure (ADR-207 v6); `outcome` is the first try's. */
  retried?: boolean;
  /** When the retry failed too: its own reason. */
  retryOutcome?: PiiRedactionModelFallbackReason;
}>;

/** One strict-analysis batch, as the redaction pass hands it to Presidio. */
type ModelClearInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  /** The level in force (policy reconciled with the request); absent when none was resolved. */
  effectivePiiLevel?: PiiLevel | undefined;
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  /** The record's trace and span, when it has them; its spend request id is derived from it. */
  recordKey?: string | undefined;
  /** The whole batch, when only part of it is sent: price and request id stay the batch's. */
  batchTexts?: readonly string[] | undefined;
};

/**
 * The PII redaction model, for allowlisted organizations; on Cloud only for the free list or once
 * an admin accepted its price. Every other batch, and every failed one, is left to Presidio then
 * DLP: this never answers a failure with unredacted text or an empty result.
 */
export class PiiRedactionModelService {
  static create(input: {
    model: PresidioRedactionService;
    /** The process's split call slots; one per process, eight by default (ADR-207 decision 9). */
    splitSlots?: ConcurrencyLimiter | undefined;
    featureFlags: FeatureFlagApi;
    /** Whether an organization admin accepted the model's price, which Cloud needs (ADR-201). */
    organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
    scopes: DataPrivacyProjectScopeService;
    /** Self-hosted, the model comes with the Enterprise license; Cloud prices it. */
    selfHosted: boolean;
    entitlements: Pick<EntitlementApi, "getActivePlan">;
    spend: PiiRedactionSpendService;
    metrics: PiiModelMetrics;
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
  /** Evaluator and guardrail checks on the same model (ADR-213). */
  private readonly evaluation: PiiEvaluationModelService;
  private readonly model: PresidioRedactionService;
  /** One more try of a failed model call, under the breakers (ADR-207 v6). */
  private readonly retry: PiiRedactionModelRetryService;
  /** The model's split calls over the process's split slots (ADR-207). */
  private readonly splitCalls: PiiRedactionSplitCallsService;
  /** Where each project's batches go: the model, priced or not, or Presidio. */
  private readonly routing: PiiRedactionModelRoutingService;
  /** Long texts this process cleared lately, so a repeated one is not sent again. */
  private readonly repeats: PiiRedactionRepeatsService;
  private readonly featureFlags: FeatureFlagApi;
  private readonly spend: PiiRedactionSpendService;
  private readonly metrics: PiiModelMetrics;
  private readonly log: UsageLogger;

  private constructor(input: {
    model: PresidioRedactionService;
    splitSlots?: ConcurrencyLimiter | undefined;
    featureFlags: FeatureFlagApi;
    organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
    scopes: DataPrivacyProjectScopeService;
    selfHosted: boolean;
    entitlements: Pick<EntitlementApi, "getActivePlan">;
    spend: PiiRedactionSpendService;
    metrics: PiiModelMetrics;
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
    this.featureFlags = input.featureFlags;
    this.spend = input.spend;
    this.metrics = input.metrics;
    this.log = input.log;
    this.breakers = PiiRedactionModelBreakersService.create({ now: input.now });
    this.retry = PiiRedactionModelRetryService.create({
      breakers: this.breakers,
      metrics: input.metrics,
    });
    this.evaluation = PiiEvaluationModelService.create({
      model: input.model,
      splitCalls: this.splitCalls,
      routing: this.routing,
      breakers: this.breakers,
      retry: this.retry,
      spend: input.spend,
      metrics: input.metrics,
      log: input.log,
      selfHosted: input.selfHosted,
    });
  }

  /** The model's clearing of one batch, or null when the batch stays on Presidio. */
  async findClearing(input: ModelClearInput): Promise<(string | null)[] | null> {
    // A custom level, or a policy that could not be resolved, stays on Presidio exactly as
    // today: the request's own level says STRICT for both, so only the effective one counts.
    if (input.effectivePiiLevel !== "strict") return null;
    const projectId = input.projectId;
    if (!projectId) return null;
    const routing = await this.routing.routingOf({ projectId });
    if (routing.kind === "presidio") return null;

    const call = {
      organizationId: routing.organizationId,
      projectId,
      texts: input.texts.length,
      characters: batchCharactersOf(input.texts),
    };
    if (routing.kind === "not_licensed" || routing.kind === "not_accepted") {
      this.metrics.modelFellBack(routing.kind, { organizationId: routing.organizationId });
      if (routing.firstInAMinute) {
        this.#logUnsent({ ...call, outcome: routing.kind });
      }
      return null;
    }
    const { organizationId, priced } = routing;
    // The whole batch passes the size gates first; holding repeats only shrinks what is sent.
    const splitting =
      call.characters > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS &&
      (await this.#isSplitting({ organizationId, projectId }));
    if (isTooLongForModel({ characters: call.characters, splitting })) {
      this.metrics.modelFellBack("too_long", { organizationId });
      this.#logUnsent({ ...call, outcome: "too_long" });
      return null;
    }
    const scope = {
      organizationId,
      piiRedactionLevel: input.piiRedactionLevel,
      // Keyed on the entities in force: none given means the level's own, never "none".
      entities: presidioEntitiesFor(input.piiRedactionLevel, input.entities),
      spareNamesAndPlaces: input.spareNamesAndPlaces,
    };
    const recall = this.repeats.recall({ scope, texts: input.texts });
    const sent = narrowedToPending({ input, pending: recall.pending });
    const held = input.texts.length - sent.texts.length || undefined;
    if (sent.texts.length === 0) {
      // Every text is held: priced as the batch, with no call of ours to cost.
      this.metrics.modelRepeatsHeld(input.texts.length);
      this.metrics.modelCleared({ organizationId, outcome: "held" });
      this.#logUnsent({ ...call, held, outcome: "held" });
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
    const cleared = await this.#clearRouted({
      input: sent,
      organizationId,
      priced,
      projectId,
      splitting,
      call: { ...call, texts: sent.texts.length, characters: batchCharactersOf(sent.texts), held },
    });
    if (!cleared || cleared.length !== sent.texts.length) return null;
    this.metrics.modelRepeatsHeld(input.texts.length - sent.texts.length);
    this.metrics.modelCleared({ organizationId, outcome: "ok" });
    const sentScope = { ...scope, spareNamesAndPlaces: sent.spareNamesAndPlaces };
    this.repeats.remember({ scope: sentScope, texts: sent.texts, cleared });
    return recall.merge(cleared);
  }

  /** The usage line of a batch that made no call of ours. */
  #logUnsent(batch: Omit<PiiRedactionModelUsage, "findings" | "durationMs">): void {
    this.log.info({ ...batch, findings: 0, durationMs: 0 }, PII_REDACTION_MODEL_USAGE_MESSAGE);
  }

  /** One evaluator or guardrail text on the model (ADR-213); see `PiiEvaluationModelService`. */
  evaluate(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel> {
    return this.evaluation.evaluate(input);
  }

  /** Whether the project's organization can run the PII evaluator, as `evaluate` would route it. */
  evaluationAccessOf(input: { projectId: string }): Promise<PiiEvaluationAccess> {
    return this.evaluation.evaluationAccessOf(input);
  }

  /** The batch less the texts the process holds, sized by the whole batch: one call or split. */
  async #clearRouted({
    input,
    organizationId,
    priced,
    projectId,
    splitting,
    call,
  }: {
    input: ModelClearInput;
    organizationId: string;
    priced: boolean;
    projectId: string;
    splitting: boolean;
    call: Omit<PiiRedactionModelUsage, "findings" | "outcome" | "durationMs">;
  }): Promise<(string | null)[] | null> {
    const plan = planSpan({ texts: input.texts, splitting });
    if (plan.kind === "too_long") return null;
    if (plan.kind === "split") {
      return this.#clearSplit({
        input,
        organizationId,
        priced,
        projectId,
        call,
        calls: plan.calls,
      });
    }
    return this.#clearSingle({ input, organizationId, priced, projectId, call });
  }

  /** A batch of 8,000 characters or less in one call, as before ADR-207, retried once (v6). */
  async #clearSingle({
    input,
    organizationId,
    priced,
    projectId,
    call,
  }: {
    input: ModelClearInput;
    organizationId: string;
    /** As routing priced the batch; never read again after the call. */
    priced: boolean;
    projectId: string;
    call: Omit<PiiRedactionModelUsage, "findings" | "outcome" | "durationMs">;
  }): Promise<(string | null)[] | null> {
    const admission = this.breakers.admit("single");
    if (admission === "refused") {
      this.metrics.modelFellBack("breaker_open", { organizationId });
      this.#logUnsent({ ...call, outcome: "breaker_open" });
      return null;
    }

    const startedAt = performance.now();
    const tried = await this.retry.once({
      kind: "single",
      admission,
      attempt: () => this.model.clearAttempt(input),
    });
    const { result } = tried;
    const line = { ...call, durationMs: elapsedSince(startedAt), ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      // A fallback is counted by its first failure; the retry's is `retryOutcome` (ADR-207 v6).
      const failure = tried.retried ? tried.first : result;
      this.metrics.modelFellBack(failure.reason, { organizationId });
      const errorName = failureName(failure.error);
      this.log.warn(
        { ...line, findings: 0, outcome: failure.reason, errorName },
        PII_REDACTION_MODEL_USAGE_MESSAGE,
      );
      return null;
    }
    const { cleared, findings } = result;
    this.log.info({ ...line, findings, outcome: "ok" }, PII_REDACTION_MODEL_USAGE_MESSAGE);
    await this.spend.record({
      organizationId,
      projectId,
      texts: input.batchTexts ?? input.texts,
      recordKey: input.recordKey,
      callDurationsMs: [result.durationMs],
      priced,
    });
    return cleared;
  }

  /**
   * A long batch through split calls to the model (ADR-207): its slots waited for and every call
   * within one 50 s budget, tried once more on any failure; then the span goes to Presidio.
   */
  async #clearSplit({
    input,
    organizationId,
    priced,
    projectId,
    call,
    calls,
  }: {
    input: ModelClearInput;
    organizationId: string;
    /** As routing priced the batch; never read again after the calls. */
    priced: boolean;
    projectId: string;
    call: Omit<PiiRedactionModelUsage, "findings" | "outcome" | "durationMs">;
    calls: readonly SplitCall[];
  }): Promise<(string | null)[] | null> {
    const spanCall = { ...call, calls: calls.length };
    const fallBack = (
      outcome: Exclude<PiiRedactionModelUsage["outcome"], "ok" | "held">,
      line: Omit<PiiRedactionModelUsage, "findings" | "outcome"> = { ...spanCall, durationMs: 0 },
      errorName?: string,
    ) => {
      this.metrics.modelFellBack(outcome, { organizationId });
      const fields = { ...line, findings: 0, outcome, ...(errorName ? { errorName } : {}) };
      this.log.warn(fields, PII_REDACTION_MODEL_USAGE_MESSAGE);
      return null;
    };
    const placeable = calls
      .flatMap((c) => c.pieces)
      .filter((piece) => !piece.whole)
      .every((p) => isPlaceablePiece(pieceTextOf({ texts: input.texts, piece: p })));
    if (!placeable) return fallBack("unplaceable");
    const admission = this.breakers.admit("split");
    if (admission === "refused") return fallBack("breaker_open");

    const startedAt = performance.now();
    const tried = await this.retry.once({
      kind: "split",
      admission,
      attempt: (current) =>
        this.splitCalls.attempt({
          input,
          calls,
          onWait: () => this.metrics.modelPressure("slot_wait"),
          onLateUnavailable: () => this.breakers.open("split"),
          mayCall: () => this.breakers.stillAdmits({ kind: "split", admission: current }),
        }),
    });
    const { result } = tried;
    const line = { ...spanCall, durationMs: elapsedSince(startedAt), ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      const failure = tried.retried ? tried.first : result;
      const errorName = failure.error === undefined ? undefined : failureName(failure.error);
      return fallBack(failure.reason, line, errorName);
    }
    const cleared = clearSplitSpan({
      texts: input.texts,
      answers: result.answers,
      spareNamesAndPlaces: input.spareNamesAndPlaces,
    });
    if (cleared === "unplaceable") return fallBack("unplaceable", line);
    const findings = splitFindingsCount({ texts: input.texts, answers: result.answers });
    this.log.info({ ...line, findings, outcome: "ok" }, PII_REDACTION_MODEL_USAGE_MESSAGE);
    await this.spend.record({
      organizationId,
      projectId,
      texts: input.batchTexts ?? input.texts,
      recordKey: input.recordKey,
      callDurationsMs: result.callDurationsMs,
      priced,
    });
    return cleared;
  }

  /** Whether this batch may split: a channel that takes split calls, and the org's split flag. */
  async #isSplitting({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }): Promise<boolean> {
    if (!this.splitCalls.canSplit()) return false;
    try {
      return await this.featureFlags.isEnabled(PII_REDACTION_MODEL_SPLIT_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      this.log.warn(
        { projectId, reason: failureName(error) },
        "PII redaction model split flag could not be read; not splitting",
      );
      return false;
    }
  }
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

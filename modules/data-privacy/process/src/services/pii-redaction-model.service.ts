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
  errorDetailOf,
  failureName,
  oversizedOf,
  narrowedToPending,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
  PII_REDACTION_MODEL_SPLIT_FLAG,
  PII_REDACTION_MODEL_USAGE_MESSAGE,
  retryFieldsOf,
  SINGLE_CALL_RULES,
  SPLIT_RUN_RULES,
  splitRetryFieldsOf,
} from "../rules/pii-redaction-model.rules.ts";
import { usageSizesOf } from "../rules/pii-redaction-outcome.rules.ts";
import {
  clearSplitSpan,
  isBlankText,
  isTooLongForModel,
  piecePlacementOf,
  pieceTextOf,
  planSpan,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiModelMetrics } from "./pii-analysis-metrics-otel.service.ts";
import { PiiEvaluationModelService } from "./pii-evaluation-model.service.ts";
import type { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";
import { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import { PiiRedactionModelRetryService } from "./pii-redaction-model-retry.service.ts";
import { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import {
  type FallbackOutcome,
  type PiiRedactionModelUsage,
  type UsageCall,
  type UsageLogger,
  PiiRedactionModelUsageService,
} from "./pii-redaction-model-usage.service.ts";
import { PiiRedactionRepeatsService } from "./pii-redaction-repeats.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/** A batch that went to Presidio, as its count and usage line name it. */
type Fallback = Parameters<PiiRedactionModelUsageService["fellBack"]>[0];

/** One strict-analysis batch, as the redaction pass hands it to Presidio. */
type ModelClearInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  /** The level in force (policy reconciled with the request); absent when none was resolved. */
  effectivePiiLevel?: PiiLevel | undefined;
  /** The project's policy could not be resolved, so its level is not known (not merely unset). */
  levelUnresolved?: true | undefined;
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
    pieceAnswers?: PiiPieceAnswersService | undefined;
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
  /** A single call and its further tries, under its breaker (ADR-207 decision 15). */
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
  /** Every fallback's count and usage line. */
  private readonly usage: PiiRedactionModelUsageService;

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
    pieceAnswers?: PiiPieceAnswersService | undefined;
    log: UsageLogger;
    now: () => number;
  }) {
    this.model = input.model;
    this.breakers = PiiRedactionModelBreakersService.create({ now: input.now });
    this.splitCalls = PiiRedactionSplitCallsService.create({
      model: input.model,
      breakers: this.breakers,
      metrics: input.metrics,
      slots: input.splitSlots,
      pieceAnswers: input.pieceAnswers,
    });
    this.routing = PiiRedactionModelRoutingService.create(input);
    this.repeats = PiiRedactionRepeatsService.create({ now: input.now });
    this.featureFlags = input.featureFlags;
    this.spend = input.spend;
    this.metrics = input.metrics;
    this.log = input.log;
    this.retry = PiiRedactionModelRetryService.create({
      breakers: this.breakers,
      metrics: input.metrics,
    });
    this.evaluation = PiiEvaluationModelService.create({
      ...input,
      splitCalls: this.splitCalls,
      routing: this.routing,
      breakers: this.breakers,
      retry: this.retry,
    });
    this.usage = PiiRedactionModelUsageService.create({
      metrics: input.metrics,
      log: input.log,
      routing: this.routing,
    });
  }

  /** The model's clearing of one batch, or null when the batch stays on Presidio. */
  async findClearing(input: ModelClearInput): Promise<(string | null)[] | null> {
    // A custom level, or a policy that could not be resolved, stays on Presidio exactly as
    // today: the request's own level says STRICT for both, so only the effective one counts.
    const projectId = input.projectId;
    if (!projectId) return null;
    if (input.effectivePiiLevel !== "strict") {
      // Counted on the side: the batch goes to Presidio without waiting for the count's reads.
      if (input.levelUnresolved)
        void this.usage.countUnresolvedLevel({ texts: input.texts, projectId });
      return null;
    }
    const characters = batchCharactersOf(input.texts);
    const routing = await this.#modelRoutingOf({ input, projectId, characters });
    if (!routing) return null;
    const { organizationId, priced } = routing;
    const call = {
      organizationId,
      projectId,
      texts: input.texts.length,
      characters,
      ...oversizedOf(characters),
    };
    // The whole batch passes the size gates first; holding repeats only shrinks what is sent.
    const splitting =
      characters > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS &&
      (await this.#isSplitting({ organizationId, projectId }));
    // An unread flag is a routing failure, not a length the model refused.
    if (splitting === "unread") return this.#fellBack({ call, outcome: "routing_error" });
    if (isTooLongForModel({ characters, splitting })) {
      return this.#fellBack({ call, outcome: "too_long" });
    }
    // Only whitespace, which the model would trim away: nothing to find, send, hold or price.
    if (splitting && input.texts.every(isBlankText)) {
      const line = { ...call, calls: 0 };
      this.metrics.modelCleared({ organizationId, outcome: "ok", sizes: okSizesOf(line) });
      this.#logUnsent({ ...line, outcome: "ok" });
      return input.texts.map(() => null);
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
      const line = { ...call, held };
      const sizes = usageSizesOf({ line, outcome: "held" });
      this.metrics.modelCleared({ organizationId, outcome: "held", sizes });
      this.#logUnsent({ ...line, outcome: "held" });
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
    if (!cleared) return null;
    this.metrics.modelRepeatsHeld(input.texts.length - sent.texts.length);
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

  /** The model routing of a batch, or null when it stays on Presidio, counted when it fell back. */
  async #modelRoutingOf({
    input,
    projectId,
    characters,
  }: {
    input: ModelClearInput;
    projectId: string;
    characters: number;
  }): Promise<Readonly<{ organizationId: string; priced: boolean }> | null> {
    const routing = await this.routing.routingOf({ projectId });
    if (routing.kind === "model") return routing;
    if (routing.kind === "presidio") return null;
    const { organizationId } = routing;
    const call = {
      organizationId,
      projectId,
      texts: input.texts.length,
      characters,
      ...oversizedOf(characters),
    };
    // Refused routings log their line once a minute; a failed read logged its own warning.
    const line = routing.kind !== "routing_error" && routing.firstInAMinute;
    this.usage.routingFellBack({ call, outcome: routing.kind, line });
    return null;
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
    call: UsageCall;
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

  /** A batch of 8,000 characters or less: one call and its further tries (ADR-207 decision 15). */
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
    call: UsageCall;
  }): Promise<(string | null)[] | null> {
    const admission = this.breakers.admit("single");
    if (admission === "refused") return this.#fellBack({ call, outcome: "breaker_open" });

    const startedAt = performance.now();
    const tried = await this.retry.run({
      kind: "single",
      admission,
      rules: SINGLE_CALL_RULES.redaction,
      attempt: () => this.model.clearAttempt(input),
    });
    const { result } = tried;
    const durationMs = elapsedSince(startedAt);
    const line = { ...call, ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      // A fallback is counted by its first failure; the last retry's is `retryOutcome`.
      const { reason, error } = tried.retried ? tried.first : result;
      return this.#fellBack({
        call: line,
        outcome: reason,
        durationMs,
        detail: reason === "error" ? errorDetailOf(error) : undefined,
        level: "warn",
        error,
      });
    }
    const { cleared, findings } = result;
    this.log.info(
      { ...line, findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    this.metrics.modelCleared({ organizationId, outcome: "ok", sizes: okSizesOf(line) });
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
   * A long batch through split calls to the model (ADR-207): its waits and calls within one 15
   * minute deadline, a failed piece tried again on its own; else the whole span goes to Presidio.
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
    call: UsageCall;
    calls: readonly SplitCall[];
  }): Promise<(string | null)[] | null> {
    const spanCall = { ...call, calls: calls.length };
    const fallBack = (
      outcome: FallbackOutcome,
      {
        line = spanCall,
        ...how
      }: Pick<Fallback, "durationMs" | "detail" | "error"> & { line?: UsageCall } = {},
    ) => this.#fellBack({ call: line, outcome, level: "warn", ...how });
    const refused = calls
      .flatMap((c) => c.pieces)
      .filter((piece) => !piece.whole)
      .map((p) => piecePlacementOf(pieceTextOf({ texts: input.texts, piece: p })))
      .find((placement): placement is "pre_json" | "pre_space" => placement !== "placeable");
    if (refused) return fallBack("unplaceable", { detail: refused });

    const startedAt = performance.now();
    const result = await withDeadline({
      ms: PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
      run: (deadline) =>
        this.splitCalls.run({ input, calls, deadline, rules: SPLIT_RUN_RULES.redaction }),
    });
    const durationMs = elapsedSince(startedAt);
    const line = { ...spanCall, ...splitRetryFieldsOf(result) };
    if (result.kind === "failed") {
      const { reason, error } = result;
      const detail = reason === "error" ? errorDetailOf(error) : undefined;
      return fallBack(reason, { line, durationMs, detail, error });
    }
    const cleared = clearSplitSpan({
      texts: input.texts,
      answers: result.answers,
      spareNamesAndPlaces: input.spareNamesAndPlaces,
    });
    if ("unplaceable" in cleared) {
      return fallBack("unplaceable", { line, durationMs, detail: cleared.unplaceable });
    }
    this.log.info(
      { ...line, findings: cleared.findings, outcome: "ok", durationMs },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
    this.metrics.modelCleared({ organizationId, outcome: "ok", sizes: okSizesOf(line) });
    await this.spend.record({
      organizationId,
      projectId,
      texts: input.batchTexts ?? input.texts,
      recordKey: input.recordKey,
      callDurationsMs: result.callDurationsMs,
      priced,
    });
    return cleared.texts;
  }

  /** A fallback counted and logged in the one place, then the null that sends it to Presidio. */
  #fellBack(fallback: Fallback): null {
    this.usage.fellBack(fallback);
    return null;
  }

  /**
   * Whether this batch may split: a channel that takes split calls, and the org's split flag;
   * `unread` when the flag could not be read, so the batch is not split either.
   */
  async #isSplitting({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }): Promise<boolean | "unread"> {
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
      return "unread";
    }
  }
}

/** An answered batch's sizes for the tally, as its usage line has them. */
function okSizesOf(line: Parameters<typeof usageSizesOf>[0]["line"]) {
  return usageSizesOf({ line, outcome: "ok" });
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

/** `run` under a deadline of `ms` from now, its timer gone once it settles. */
async function withDeadline<T>({
  ms,
  run,
}: {
  ms: number;
  run: (deadline: AbortSignal) => Promise<T>;
}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

import type { PiiLevel } from "@langwatch/data-privacy-contract";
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
  failureOutcomeOf,
  narrowedToPending,
  PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
  type ModelCallContext,
  PII_REDACTION_MODEL_SPLIT_FLAG,
} from "../rules/pii-redaction-model.rules.ts";
import {
  clearSplitSpan,
  fitsSpanBudget,
  isTooLongForModel,
  piecePlacementOf,
  pieceTextOf,
  planSpan,
  type SplitCall,
  splitFindingsCount,
  type UnplaceableDetail,
} from "../rules/pii-redaction-split.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiModelMetrics } from "./pii-analysis-metrics-otel.service.ts";
import { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import {
  type FallbackOutcome,
  PII_REDACTION_MODEL_USAGE_MESSAGE as USAGE_MESSAGE,
  type UsageCall,
  type UsageLogger,
  PiiRedactionModelUsageService,
} from "./pii-redaction-model-usage.service.ts";
import { PiiRedactionRepeatsService } from "./pii-redaction-repeats.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/**
 * Whether this process sends routed batches to the model. Closed: every batch tries it. Open:
 * none does until `until`; the first batch after that tries it alone and pushes `until` one
 * cool-down on, so a try that never settles cannot keep the model skipped for good.
 */
type ModelBreaker = Readonly<{ kind: "closed" }> | Readonly<{ kind: "open"; until: number }>;

/** How one batch was let through the breaker: as usual, or as the one try after a cool-down. */
type BreakerAdmission = "call" | "probe";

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

  /**
   * Per process, not per organization: the model is one deployment for every organization, so
   * when it is slow it is slow for all of them, and a per-organization breaker would pay the
   * time cap once per organization instead of once per process.
   */
  readonly #breakers: Record<ModelCallContext, ModelBreaker> = {
    single: { kind: "closed" },
    split: { kind: "closed" },
  };
  private readonly model: PresidioRedactionService;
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
  private readonly now: () => number;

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
    this.usage = PiiRedactionModelUsageService.create({
      metrics: input.metrics,
      log: input.log,
      routing: this.routing,
    });
    this.now = input.now;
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
    const call = { organizationId, projectId, texts: input.texts.length, characters };
    // The whole batch passes the size gates first; holding repeats only shrinks what is sent.
    const splitting =
      characters > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS &&
      (await this.#isSplitting({ organizationId, projectId }));
    // An unread flag is a routing failure, not a length the model refused.
    if (splitting === "unread") return this.#fellBack({ call, outcome: "routing_error" });
    if (isTooLongForModel({ characters, splitting })) {
      return this.#fellBack({ call, outcome: "too_long" });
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
      this.log.info({ ...call, held, findings: 0, outcome: "held", durationMs: 0 }, USAGE_MESSAGE);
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
    if (cleared.length !== sent.texts.length) {
      // Its spend is already recorded, as before: counted here, so the gap is seen, not fixed.
      return this.#fellBack({
        call,
        outcome: "bad_answer",
        level: "warn",
        message: "PII redaction model answered a different number of texts; using Presidio",
      });
    }
    this.metrics.modelRepeatsHeld(input.texts.length - sent.texts.length);
    this.metrics.modelCleared({ organizationId, outcome: "ok" });
    const sentScope = { ...scope, spareNamesAndPlaces: sent.spareNamesAndPlaces };
    this.repeats.remember({ scope: sentScope, texts: sent.texts, cleared });
    return recall.merge(cleared);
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
    const call = { organizationId, projectId, texts: input.texts.length, characters };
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

  /** A batch of 8,000 characters or less in one call, as before ADR-207. */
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
    const admission = this.#admit("single");
    if (!admission) return this.#fellBack({ call, outcome: "breaker_open" });

    const startedAt = performance.now();
    try {
      const { cleared, findings } = await this.model.clearCounting(input);
      const durationMs = elapsedSince(startedAt);
      this.#settle({ kind: "single", admission, unavailable: false });
      this.log.info({ ...call, findings, outcome: "ok", durationMs }, USAGE_MESSAGE);
      await this.spend.record({
        organizationId,
        projectId,
        texts: input.batchTexts ?? input.texts,
        recordKey: input.recordKey,
        callDurationsMs: [durationMs],
        priced,
      });
      return cleared;
    } catch (error) {
      const outcome = failureOutcomeOf(error);
      this.#settle({ kind: "single", admission, unavailable: outcome !== "error" });
      return this.#fellBack({
        call,
        outcome,
        durationMs: elapsedSince(startedAt),
        detail: outcome === "error" ? errorDetailOf(error) : undefined,
        level: "warn",
        error,
      });
    }
  }

  /**
   * A long batch through split calls to the model (ADR-207): the free slots taken at once, never
   * waited for; one 50 s budget for every call; the first failure sends the whole span to Presidio.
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
      { durationMs = 0, detail }: { durationMs?: number; detail?: UnplaceableDetail } = {},
    ) => this.#fellBack({ call: spanCall, outcome, durationMs, detail });
    const refused = calls
      .flatMap((c) => c.pieces)
      .filter((piece) => !piece.whole)
      .map((p) => piecePlacementOf(pieceTextOf({ texts: input.texts, piece: p })))
      .find((placement): placement is "pre_json" | "pre_space" => placement !== "placeable");
    if (refused) return fallBack("unplaceable", { detail: refused });
    const slots = Math.min(this.splitCalls.freeSlots(), calls.length);
    if (slots < 1 || !fitsSpanBudget({ calls, slots })) return fallBack("busy");
    const admission = this.#admit("split");
    if (!admission) return fallBack("breaker_open");

    const startedAt = performance.now();
    // A sibling's timeout or throttle after the span ended still opens the breaker.
    const late = { settled: false, unavailable: false };
    const onUnavailable = () => {
      late.unavailable = true;
      if (late.settled) this.#openBreaker("split");
    };
    const outcome = await this.splitCalls.run({ input, calls, slots, onUnavailable });
    const durationMs = elapsedSince(startedAt);
    late.settled = true;
    if (outcome.kind === "failed") {
      const unavailable = outcome.reason !== "error" || late.unavailable;
      this.#settle({ kind: "split", admission, unavailable });
      return this.#fellBack({
        call: spanCall,
        outcome: outcome.reason,
        durationMs,
        detail: outcome.reason === "error" ? errorDetailOf(outcome.error) : undefined,
        level: "warn",
        error: outcome.error,
      });
    }
    this.#settle({ kind: "split", admission, unavailable: false });
    const cleared = clearSplitSpan({
      texts: input.texts,
      answers: outcome.answers,
      spareNamesAndPlaces: input.spareNamesAndPlaces,
    });
    if (!Array.isArray(cleared)) {
      return fallBack("unplaceable", { durationMs, detail: cleared.unplaceable });
    }
    const findings = splitFindingsCount({ texts: input.texts, answers: outcome.answers });
    this.log.info(
      { ...call, findings, outcome: "ok", durationMs, calls: calls.length },
      USAGE_MESSAGE,
    );
    await this.spend.record({
      organizationId,
      projectId,
      texts: input.batchTexts ?? input.texts,
      recordKey: input.recordKey,
      callDurationsMs: outcome.callDurationsMs,
      priced,
    });
    return cleared;
  }

  /** A fallback counted and logged in the one place, then the null that sends it to Presidio. */
  #fellBack(fallback: Parameters<PiiRedactionModelUsageService["fellBack"]>[0]): null {
    this.usage.fellBack(fallback);
    return null;
  }

  /** Whether a batch may call the model now, and how; null while the breaker is open. */
  #admit(kind: ModelCallContext): BreakerAdmission | null {
    const breaker = this.#breakers[kind];
    if (breaker.kind === "closed") return "call";
    if (this.now() < breaker.until) return null;
    this.#openBreaker(kind);
    return "probe";
  }

  /**
   * A timeout or a throttle opens the breaker, whichever batch saw it. Only the probe closes it:
   * a batch that set off before the breaker opened and answers late says nothing about now. Any
   * other answer to the probe, even a refusal, shows the model is reachable in time.
   */
  #settle({
    kind,
    admission,
    unavailable,
  }: {
    kind: ModelCallContext;
    admission: BreakerAdmission;
    unavailable: boolean;
  }): void {
    if (unavailable) this.#openBreaker(kind);
    else if (admission === "probe") this.#breakers[kind] = { kind: "closed" };
  }

  #openBreaker(kind: ModelCallContext): void {
    this.#breakers[kind] = {
      kind: "open",
      until: this.now() + PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
    };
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

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

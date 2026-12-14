/**
 * One metered judge call (ADR-174 decisions 8, 10, 14, 15): cloud only, unknown project, budget,
 * classify, price, priced fact; a refusal is returned. An own model skips all but the call (ADR-182
 * decision 7). Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  INSTANT_EVAL_FREE_BUDGET_USD,
  INSTANT_EVAL_PRICING,
  InstantEvalFreeBudgetExhaustedError,
  InstantEvalJudgeStoppedError,
  isInstantEvalSpendBillable,
  pickInstantEvalJudgementRoutedSpend,
  pickInstantEvalRoutedSpend,
  instantEvalSkipped,
  type InstantEvalClassification,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeCall,
  type InstantEvalJudgement,
  type InstantEvalJudgeRefusalCode,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeSpendPricedEventData,
  type InstantEvalJudgeSpendRecord,
  type InstantEvalPricing,
  type InstantEvalRoutedSpend,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type {
  InstantEvalClassifierChannel,
  InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalDecisionModelChannel } from "../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalProviderSpend } from "../channels/instant-eval-judge.channels.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import { instantEvalJudgeBudgetOf } from "../rules/instant-eval-judge-budget.rules.ts";
import {
  instantEvalJudgeHoldIdOf,
  instantEvalJudgeHoldLimitNanoUsd,
} from "../rules/instant-eval-judge-hold.rules.ts";
import {
  instantEvalJudgeSpendPricedOf,
  instantEvalJudgeSpendRequestId,
} from "../rules/instant-eval-judge-spend.rules.ts";
import { InstantEvalJudgeOwnModelUsageService } from "./instant-eval-judge-own-model-usage.service.ts";
import type { InstantEvalJudgeRouterService } from "./instant-eval-judge-router.service.ts";
import {
  InstantEvalJudgeSingleHoldService,
  type InstantEvalJudgeSingleHold,
} from "./instant-eval-judge-single-hold.service.ts";
import { InstantEvalJudgeStopRecordingService } from "./instant-eval-judge-stop-recording.service.ts";

const defaultLogger: Logger = createLogger("langwatch:instant-eval-judge:judge");

/** The two levels the judge call logs at, injected so a test can read them. */
type InstantEvalJudgeLogger = Pick<Logger, "warn" | "error">;

const PROJECT_UNKNOWN_MESSAGE =
  "Instant Evals has not learned this project yet, so it judged nothing.";
const NOT_CONFIGURED_MESSAGE =
  "Instant Evals judges only on LangWatch cloud, so this installation judged nothing.";

type InstantEvalJudgeServiceDeps = Readonly<{
  repositories: Pick<InstantEvalJudgeRepositories, "projects" | "usageBilling" | "spend" | "holds">;
  /** LangWatch's own classifier; absent where the deployment holds no key. */
  classifier: InstantEvalClassifierChannel | undefined;
  /** An organization's own decision model, unmetered and uncapped (ADR-182 decision 7). */
  decisionModels: InstantEvalDecisionModelChannel;
  /** Where an own model's provider tokens are written; absent writes nothing (ADR-193). */
  spend?: InstantEvalProviderSpend;
  /** Paces every classify send over the module's own rate buckets. */
  limiter: InstantEvalRateLimiter;
  /** Answers a call that carries a route. */
  router: InstantEvalJudgeRouterService;
  /** The router's prices; a routed spend is priced from its cost at this markup. */
  routePricing: InstantEvalJudgeRoutePricing;
  /** LangWatch cloud, the only install a judge call is answered on. */
  isCloud: boolean;
  /** Appends the priced fact; the judge's spend row and gateway's ledger row follow from it. */
  recordSpendPriced: (fact: InstantEvalJudgeSpendPricedEventData) => Promise<void>;
  mintRequestId: () => string;
  now: () => Instant;
  /**
   * The most a routed search call can cost us, in nano-USD; none when the call does not route.
   * A free organization is admitted only when this at the markup fits in what is left.
   */
  routedSearchCeilingNanoUsd?: (input: {
    text: string;
    questions: InstantEvalClassification["questions"];
  }) => number | undefined;
  /** The published rates; a test names its own so a price comes out round. */
  pricing?: InstantEvalPricing;
  logger?: InstantEvalJudgeLogger;
}>;

const DROPPED = { isRouteDropped: true } as const;

export class InstantEvalJudgeService {
  private readonly logger: InstantEvalJudgeLogger;
  private readonly singleHolds: InstantEvalJudgeSingleHoldService;
  private readonly ownModelUsage: InstantEvalJudgeOwnModelUsageService;
  private readonly stopRecording: InstantEvalJudgeStopRecordingService;

  private constructor(private readonly deps: InstantEvalJudgeServiceDeps) {
    this.logger = deps.logger ?? defaultLogger;
    this.singleHolds = InstantEvalJudgeSingleHoldService.create({
      holds: deps.repositories.holds,
      logger: this.logger,
    });
    this.ownModelUsage = InstantEvalJudgeOwnModelUsageService.create({
      spend: deps.spend,
      logger: this.logger,
      now: deps.now,
      mintRequestId: deps.mintRequestId,
    });
    this.stopRecording = InstantEvalJudgeStopRecordingService.create({
      classify: (call) => this.classifyOnce(call),
      record: (paid) => this.priceAndRecord(paid),
      logger: this.logger,
    });
  }

  static create(deps: InstantEvalJudgeServiceDeps): InstantEvalJudgeService {
    return new InstantEvalJudgeService(deps);
  }

  /**
   * One unmetered classify, the one dispatch `judge` and the Api's `classify` share: an own
   * decision model, else the router for a routed call, else LangWatch's classifier, else a skip.
   */
  async classifyOnce({
    projectId,
    text,
    questions,
    signal,
    decisionModel,
    route,
    costCeiling,
    requestKey,
    countsTowardBreaker,
  }: InstantEvalClassification & {
    requestKey?: string | undefined;
  }): Promise<InstantEvalJudgement> {
    const signalArgs = signal ? [signal] : [];
    if (decisionModel) {
      const startedAt = this.deps.now().epochMilliseconds;
      const { providerUsage, ...judgement } = await this.deps.decisionModels.classify(
        { text, questions, decisionModel },
        ...signalArgs,
      );
      // The AI gateway already recorded this call against its key; a second row would bill twice.
      if (decisionModel.meteredBy === "gateway") return judgement;
      await this.ownModelUsage.record({
        projectId,
        model: decisionModel.model,
        providerUsage,
        startedAt,
        requestKey,
      });
      return judgement;
    }
    const { classifier, limiter, router } = this.deps;
    // The router skips a missing classifier itself, and its table may never reach it.
    if (route) {
      return router.classify({
        projectId,
        text,
        questions,
        route,
        ...(signal ? { signal } : {}),
        ...(costCeiling ? { costCeiling } : {}),
      });
    }
    if (!classifier) return instantEvalSkipped("classifier_not_configured");
    return classifier.classify(
      {
        projectId,
        text,
        questions,
        limiter,
        ...(countsTowardBreaker === false ? { countsTowardBreaker } : {}),
      },
      ...signalArgs,
    );
  }

  async judge({ requestKey, ...input }: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer> {
    const { projectId, decisionModel } = input;
    if (decisionModel) {
      const judgement = await this.classifyOnce({ ...input, requestKey });
      return { outcome: "judged", judgement, priceUsd: 0 };
    }
    const reserveNanoUsd = this.searchReserveNanoUsd(input);
    let call: InstantEvalClassification = input;
    let isRouteDropped = false;
    let admission = await this.admit({
      projectId,
      isRouted: input.route !== undefined,
      reserveNanoUsd,
      isHeld: reserveNanoUsd > 0,
    });
    if (admission.outcome === "refused" && reserveNanoUsd > 0) {
      // A worst case too big for what is left, or a hold that did not fit, must not refuse a
      // call the classifier can answer; the unrouted retry takes no hold.
      const { route: _route, ...unrouted } = input;
      const retry = await this.admit({ projectId, isRouted: false });
      if (retry.outcome === "admitted") {
        admission = retry;
        call = unrouted;
        isRouteDropped = true;
      }
    }
    if (admission.outcome === "refused") return admission;

    const { hold } = admission;
    const spend = { organizationId: admission.organizationId, projectId, requestKey };
    const dropped = isRouteDropped ? DROPPED : {};
    let priceUsd: number | undefined;
    try {
      const judgement = await this.stopRecording.classify({ spend, call });
      // A skip billed nothing and records nothing; a routed cost with no input tokens still bills.
      if (!isInstantEvalSpendBillable(judgement)) {
        return { outcome: "judged", judgement, priceUsd: 0, ...dropped };
      }
      const { inputTokens, costNanoUsd } = judgement;
      priceUsd = await this.priceAndRecord({ ...spend, inputTokens, costNanoUsd });
      return { outcome: "judged", judgement, priceUsd, ...dropped };
    } catch (error) {
      // A stop after paid legs carries what it charged; any other failure charged nothing.
      priceUsd = error instanceof InstantEvalJudgeStoppedError ? error.priceUsd : undefined;
      throw error;
    } finally {
      if (hold) await this.settleOrRelease({ hold, priceUsd });
    }
  }

  /** A charge settles the hold down to it; no charge, a skip or a failure releases it. */
  private async settleOrRelease({
    hold,
    priceUsd,
  }: {
    hold: InstantEvalJudgeSingleHold;
    priceUsd: number | undefined;
  }): Promise<void> {
    if (priceUsd === undefined || priceUsd <= 0) return this.singleHolds.release(hold);
    return this.singleHolds.settle({ hold, priceUsd });
  }

  /**
   * What every metered call checks before anything is sent: LangWatch Cloud, a project the judge
   * has learned, and a free budget not yet spent. A refusal names its code and calls nothing.
   */
  async admit({
    projectId,
    isRouted,
    reserveNanoUsd = 0,
    isHeld = false,
  }: {
    projectId: string;
    isRouted: boolean;
    /** A routed search call's worst-case price, which must fit in a free organization's dollar. */
    reserveNanoUsd?: number;
    /**
     * Whether a free organization's call also holds that price in the shared hold store, so calls
     * in flight together count each other. A hold that does not fit refuses, which the caller
     * answers by running the call unrouted.
     */
    isHeld?: boolean;
  }): Promise<InstantEvalJudgeAdmission> {
    // Off cloud nothing judges, so the project's placement is never the reason to give. A routed
    // call needs no hosted classifier key: boot checks the keys its table can reach.
    if (!this.deps.isCloud || (!this.deps.classifier && !isRouted)) {
      return refused({ code: "classifier_not_configured", message: NOT_CONFIGURED_MESSAGE });
    }
    const placement = await this.deps.repositories.projects.getPlacement({ projectId });
    if (placement.outcome === "unknown") {
      // The project catch-up teaches it: the log names the job, so the gap shows on first refusal.
      this.logger.warn(
        { projectId },
        "Instant Evals judge refused a project it has not learned; retry the project:record-created-facts step in Ops",
      );
      return refused({ code: "instant_eval_project_unknown", message: PROJECT_UNKNOWN_MESSAGE });
    }

    const { organizationId } = placement;
    const { budget, spentNanoUsd } = await this.budgetOf({ organizationId, reserveNanoUsd });
    if (budget.outcome === "exhausted") return exhausted({ spentUsd: budget.spentUsd });
    if (!isHeld || budget.outcome !== "within") return { outcome: "admitted", organizationId };

    const taken = await this.singleHolds.take({
      organizationId,
      holdId: instantEvalJudgeHoldIdOf({ mintedId: this.deps.mintRequestId() }),
      nanoUsd: reserveNanoUsd,
      limitNanoUsd: instantEvalJudgeHoldLimitNanoUsd({ spentNanoUsd }),
    });
    if (taken.outcome === "held") {
      return { outcome: "admitted", organizationId, hold: taken.hold };
    }
    return exhausted({ spentUsd: Number(spentNanoUsd) / 1_000_000_000 });
  }

  /**
   * One paid call, priced and recorded. The router prices all it returns: a cost marks routed.
   * `model` and `requests` are a routed job's own spend model and count, when it has them.
   */
  async priceAndRecord({
    organizationId,
    projectId,
    requestKey,
    inputTokens,
    costNanoUsd,
    model,
    requests,
  }: {
    organizationId: string;
    projectId: string;
    requestKey?: string | undefined;
    inputTokens: number;
    costNanoUsd: number | undefined;
    model?: string | undefined;
    requests?: number | undefined;
  }): Promise<number> {
    const routed = this.priced(pickInstantEvalJudgementRoutedSpend({ inputTokens, costNanoUsd }));
    const { priceUsd, fact } = instantEvalJudgeSpendPricedOf({
      organizationId,
      projectId,
      requestId: instantEvalJudgeSpendRequestId({
        requestKey,
        mint: this.deps.mintRequestId,
      }),
      inputTokens,
      occurredAt: this.deps.now().epochMilliseconds,
      requests,
      ...this.pricing(),
      routed: routed && { ...routed, model },
    });
    await this.record({ fact });
    return priceUsd;
  }

  /**
   * A run's or judged query's spend, under the organization its caller resolved: no project
   * placement and no budget is read here, since runs keep their own $1 check (decision 12).
   * A fact that cannot be stored throws, so a run's finish retries onto the same request id.
   */
  async recordSpend({
    organizationId,
    projectId,
    requestId,
    inputTokens,
    costNanoUsd,
    routedInputTokens,
    requests,
    runId,
    occurredAt,
  }: InstantEvalJudgeSpendRecord): Promise<void> {
    if (!isInstantEvalSpendBillable({ inputTokens, costNanoUsd })) return;
    const { fact } = instantEvalJudgeSpendPricedOf({
      organizationId,
      projectId,
      requestId,
      inputTokens,
      occurredAt,
      requests,
      runId,
      ...this.pricing(),
      routed: this.priced(pickInstantEvalRoutedSpend({ costNanoUsd, routedInputTokens })),
    });
    await this.deps.recordSpendPriced(fact);
  }

  /** A routed spend is priced from its routed cost at the router's prices; none, as before. */
  private priced(routed: InstantEvalRoutedSpend | undefined) {
    return routed && { ...routed, pricing: this.deps.routePricing };
  }

  private pricing(): { pricing?: InstantEvalPricing } {
    return this.deps.pricing ? { pricing: this.deps.pricing } : {};
  }

  /** The search call's worst-case price at the markup; zero for any other call. */
  private searchReserveNanoUsd({ route, text, questions }: InstantEvalClassification): number {
    if (route?.job !== "search") return 0;
    const ceiling = this.deps.routedSearchCeilingNanoUsd?.({ text, questions });
    if (ceiling === undefined) return 0;
    const { markup } = this.deps.pricing ?? INSTANT_EVAL_PRICING;
    return Math.ceil(ceiling * markup);
  }

  /** Only the judge call reads the usage-billing copy; an organization never folded is capped. */
  private async budgetOf({
    organizationId,
    reserveNanoUsd = 0,
  }: {
    organizationId: string;
    reserveNanoUsd?: number;
  }) {
    const { usageBilling, spend } = this.deps.repositories;
    const [billing, total] = await Promise.all([
      usageBilling.getUsageBilling({ organizationId }),
      spend.getTotal({ organizationId }),
    ]);
    const budget = instantEvalJudgeBudgetOf({
      usageBilled: billing.outcome === "folded" && billing.fact.usageBilled,
      spentNanoUsd: total.spendNanoUsd,
      reserveNanoUsd: BigInt(reserveNanoUsd),
    });
    return { budget, spentNanoUsd: total.spendNanoUsd };
  }

  /**
   * The classifier was paid, so a cancelled caller still records. A fact that cannot be appended
   * is logged and the verdict kept, as a judged query does today (ADR-174 decision 8).
   */
  private async record({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    try {
      await this.deps.recordSpendPriced(fact);
    } catch (error) {
      this.logger.error(
        {
          error,
          organizationId: fact.organizationId,
          projectId: fact.projectId,
          requestId: fact.requestId,
          priceNanoUsd: fact.priceNanoUsd,
        },
        "Instant Evals judge spend could not be recorded; the verdict is kept",
      );
    }
  }
}

type InstantEvalJudgeRefusal = Extract<InstantEvalJudgeAnswer, { outcome: "refused" }>;

/** A call that may go on, under the organization its project belongs to, or its refusal. */
export type InstantEvalJudgeAdmission =
  | Readonly<{ outcome: "admitted"; organizationId: string; hold?: InstantEvalJudgeSingleHold }>
  | InstantEvalJudgeRefusal;

function refused({
  code,
  message,
}: {
  code: InstantEvalJudgeRefusalCode;
  message: string;
}): InstantEvalJudgeRefusal {
  return { outcome: "refused", code, message };
}

function exhausted({ spentUsd }: { spentUsd: number }): InstantEvalJudgeRefusal {
  const { message } = new InstantEvalFreeBudgetExhaustedError({
    spentUsd,
    budgetUsd: INSTANT_EVAL_FREE_BUDGET_USD,
  });
  return refused({ code: "instant_eval_free_budget_exhausted", message });
}

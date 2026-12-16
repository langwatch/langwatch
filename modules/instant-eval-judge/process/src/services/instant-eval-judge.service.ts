/**
 * One metered judge call (ADR-174 decisions 8, 10, 14, 15): cloud only, unknown project, budget
 * and its hold, classify, price, priced fact; a refusal is returned. An own model skips all but
 * the call (ADR-182 decision 7). Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  InstantEvalJudgeStoppedError,
  isInstantEvalSpendBillable,
  pickInstantEvalJudgementRoutedSpend,
  pickInstantEvalRoutedSpend,
  instantEvalSkipped,
  type InstantEvalClassification,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeCall,
  type InstantEvalJudgement,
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
import type { InstantEvalJudgePosted } from "../repositories/instant-eval-judge-hold.repository.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeRefusalOf as refused,
  type InstantEvalJudgeRefusal,
} from "../rules/instant-eval-judge-refusal.rules.ts";
import {
  instantEvalJudgeSpendPricedOf,
  instantEvalJudgeSpendRequestId,
} from "../rules/instant-eval-judge-spend.rules.ts";
import { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";
import { InstantEvalJudgeOwnModelUsageService } from "./instant-eval-judge-own-model-usage.service.ts";
import type { InstantEvalJudgeRouterService } from "./instant-eval-judge-router.service.ts";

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
  /** A judge call's hold id; its own source, so a hold never takes a spend request id. */
  mintHoldId?: () => string;
  now: () => Instant;
  /** The most a routed search call can cost us, in nano-USD; none when the call does not route. */
  routedSearchCeilingNanoUsd?: (
    input: Pick<InstantEvalClassification, "text" | "questions">,
  ) => number | undefined;
  /** The published rates; a test names its own so a price comes out round. */
  pricing?: InstantEvalPricing;
  logger?: InstantEvalJudgeLogger;
}>;

export class InstantEvalJudgeService {
  private readonly logger: InstantEvalJudgeLogger;
  private readonly ownModelUsage: InstantEvalJudgeOwnModelUsageService;

  private constructor(private readonly deps: InstantEvalJudgeServiceDeps) {
    this.logger = deps.logger ?? defaultLogger;
    this.ownModelUsage = InstantEvalJudgeOwnModelUsageService.create({
      spend: deps.spend,
      logger: this.logger,
      now: deps.now,
      mintRequestId: deps.mintRequestId,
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

  async judge({ requestKey, ...call }: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer> {
    const { projectId, decisionModel } = call;
    if (decisionModel) {
      const judgement = await this.classifyOnce({ ...call, requestKey });
      return { outcome: "judged", judgement, priceUsd: 0 };
    }
    const admission = await this.admit({ projectId, isRouted: call.route !== undefined });
    if (admission.outcome === "refused") return admission;

    const { organizationId, spentNanoUsd, posted } = admission;
    if (spentNanoUsd === undefined) {
      return this.judgeAdmitted({ spend: { organizationId, projectId, requestKey }, call });
    }
    const capped = { organizationId, spentNanoUsd, posted };
    // Only a routed search call has a whole plan to hold; any other call holds as it sends.
    const isSearch = call.route?.job === "search";
    const planNanoUsd = isSearch ? this.deps.routedSearchCeilingNanoUsd?.(call) : undefined;
    const routed = await this.judgeHeld({ capped, requestKey, call, planNanoUsd });
    if (planNanoUsd === undefined || routed.outcome === "judged" || !this.deps.classifier) {
      return routed;
    }
    // The plan did not fit, so nothing was sent: the classifier's own worst case may still fit.
    const { route: _route, ...unrouted } = call;
    const answer = await this.judgeHeld({ capped, requestKey, call: unrouted });
    return answer.outcome === "judged" ? { ...answer, isRouteDropped: true } : answer;
  }

  /**
   * A capped organization's call under its own hold. With `planNanoUsd` the whole plan is held
   * before its first send, so no send is refused part way (ADR-190 decision 14).
   */
  private async judgeHeld({
    capped,
    requestKey,
    call,
    planNanoUsd,
  }: {
    capped: Parameters<InstantEvalJudgeService["callHoldOf"]>[0];
    requestKey: string | undefined;
    call: InstantEvalClassification;
    planNanoUsd?: number | undefined;
  }): Promise<InstantEvalJudgeAnswer> {
    const { organizationId, spentNanoUsd } = capped;
    const hold = this.callHoldOf(capped);
    // The hold is set to the charge before the priced fact goes, so its spend row releases it.
    const spend = {
      organizationId,
      projectId: call.projectId,
      requestKey,
      holdId: hold.id,
      beforeRecord: (priceUsd: number) => hold.finish({ priceUsd }),
    };
    let priceUsd: number | undefined;
    try {
      // A call with no route is one classifier send; a routed one holds each send in the router.
      // A refusal names spend and the holds beside it, as a run's refusal does.
      const usedNanoUsd = () => spentNanoUsd + BigInt(hold.heldBesideNanoUsd);
      const isPlanned = planNanoUsd !== undefined;
      const isHeld = isPlanned
        ? await hold.hold(planNanoUsd)
        : call.route !== undefined || (await hold.holdUnrouted(call));
      if (!isHeld) return hold.refusal({ spentNanoUsd: usedNanoUsd() });
      const costCeiling = isPlanned ? call.costCeiling : hold.besides(call.costCeiling);
      const answer = await this.judgeAdmitted({ spend, call: { ...call, costCeiling } });
      priceUsd = answer.priceUsd;
      // A send the dollar could not hold leaves a skip; a verdict another leg gave is kept.
      const isUnanswered = answer.judgement.skippedReason !== undefined;
      if ((hold.isRefused || hold.isUnavailable) && priceUsd === 0 && isUnanswered) {
        return hold.refusal({ spentNanoUsd: usedNanoUsd() });
      }
      return answer;
    } catch (error) {
      // A stop after paid legs carries what it charged; any other failure charged nothing.
      if (error instanceof InstantEvalJudgeStoppedError) priceUsd = error.priceUsd;
      throw error;
    } finally {
      await hold.finish({ priceUsd });
    }
  }

  /** A capped organization's hold for one call: what is left, less every row posted since. */
  callHoldOf({
    organizationId,
    spentNanoUsd,
    posted,
  }: {
    organizationId: string;
    spentNanoUsd: bigint;
    posted: InstantEvalJudgePosted | undefined;
  }): InstantEvalJudgeCallHoldService {
    return InstantEvalJudgeCallHoldService.create({
      holds: this.deps.repositories.holds,
      organizationId,
      spentNanoUsd,
      posted,
      ...(this.deps.mintHoldId ? { mintHoldId: this.deps.mintHoldId } : {}),
      ...this.pricing(),
      logger: this.logger,
    });
  }

  /** Classify, then price and record what it billed; a skip billed nothing and records nothing. */
  private async judgeAdmitted({
    spend,
    call,
  }: {
    spend: InstantEvalJudgeSpendTarget;
    call: InstantEvalClassification;
  }): Promise<Extract<InstantEvalJudgeAnswer, { outcome: "judged" }>> {
    const judgement = await this.classifyRecordingStop({ spend, call });
    // A routed cost with no input tokens still bills.
    if (!isInstantEvalSpendBillable(judgement))
      return { outcome: "judged", judgement, priceUsd: 0 };

    const { inputTokens, costNanoUsd } = judgement;
    const priceUsd = await this.priceAndRecord({ ...spend, inputTokens, costNanoUsd });
    return { outcome: "judged", judgement, priceUsd };
  }

  /**
   * What every metered call checks before anything is sent: LangWatch Cloud, a project the judge
   * has learned, and a free budget not yet spent. A refusal names its code and calls nothing.
   */
  async admit({
    projectId,
    isRouted,
  }: {
    projectId: string;
    isRouted: boolean;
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
    const { budget, spentNanoUsd, posted } = await InstantEvalJudgeCallHoldService.budgetOf({
      repositories: this.deps.repositories,
      organizationId,
    });
    if (budget.outcome === "exhausted") {
      return InstantEvalJudgeCallHoldService.exhausted({ spentNanoUsd });
    }
    if (budget.outcome === "uncapped") return { outcome: "admitted", organizationId };
    return { outcome: "admitted", organizationId, spentNanoUsd, posted };
  }

  /**
   * One classify; a routed stop after paid legs records what they spent under a freshly minted
   * request id, never the retry key, so the redelivery keeps the key's row. A spend that cannot be
   * written is logged with what it spent, and the stop is still what the caller gets.
   */
  private async classifyRecordingStop({
    spend,
    call,
  }: {
    spend: InstantEvalJudgeSpendTarget;
    call: InstantEvalClassification;
  }): Promise<InstantEvalJudgement> {
    try {
      return await this.classifyOnce(call);
    } catch (error) {
      if (error instanceof InstantEvalJudgeStoppedError) {
        const { organizationId, projectId, holdId, beforeRecord } = spend;
        const { inputTokens, costNanoUsd } = error;
        let priceUsd: number;
        try {
          priceUsd = await this.priceAndRecord({
            organizationId,
            projectId,
            holdId,
            beforeRecord,
            inputTokens,
            costNanoUsd,
          });
        } catch (recordError) {
          this.logger.error(
            { error: recordError, organizationId, projectId, inputTokens, costNanoUsd },
            "Instant Evals judge could not record a stopped call's paid legs; rethrowing the stop",
          );
          throw error;
        }
        throw new InstantEvalJudgeStoppedError({
          inputTokens,
          costNanoUsd,
          priceUsd,
          cause: error.cause,
        });
      }
      throw error;
    }
  }

  /**
   * One paid call, priced and recorded. The router prices all it returns: a cost marks routed.
   * `model` and `requests` are a routed job's own spend model and count, when it has them.
   */
  async priceAndRecord({
    organizationId,
    projectId,
    requestKey,
    holdId,
    beforeRecord,
    inputTokens,
    costNanoUsd,
    model,
    requests,
  }: InstantEvalJudgeSpendTarget & {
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
      holdId,
    });
    await beforeRecord?.(priceUsd);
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
    holdId,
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
      holdId,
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

/**
 * A call that may go on, under the organization its project belongs to, or its refusal. A capped
 * organization's admission carries what it has spent, which its call holds against.
 */
export type InstantEvalJudgeAdmission =
  | Readonly<{
      outcome: "admitted";
      organizationId: string;
      spentNanoUsd?: bigint;
      /** The posted total read before the spend, which a capped call's holds count from. */
      posted?: InstantEvalJudgePosted | undefined;
    }>
  | InstantEvalJudgeRefusal;

/**
 * Who a judgement's spend is charged to, under which key, and for a capped call the hold its spend
 * row releases, set to the charge by `beforeRecord` before the priced fact goes.
 */
type InstantEvalJudgeSpendTarget = Readonly<{
  organizationId: string;
  projectId: string;
  requestKey?: string | undefined;
  holdId?: string | undefined;
  beforeRecord?: ((priceUsd: number) => Promise<void>) | undefined;
}>;

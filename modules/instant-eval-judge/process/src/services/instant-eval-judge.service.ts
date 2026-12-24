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
import type { InstantEvalJudgeAdmission } from "../rules/instant-eval-judge-refusal.rules.ts";
import {
  instantEvalJudgeSpendPricedOf,
  instantEvalJudgeSpendRequestId,
  type InstantEvalJudgeSpendTarget,
} from "../rules/instant-eval-judge-spend.rules.ts";
import { InstantEvalJudgeAdmissionService } from "./instant-eval-judge-admission.service.ts";
import { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";
import {
  InstantEvalJudgeOwnModelUsageService,
  type OwnModelUsageHandOff,
} from "./instant-eval-judge-own-model-usage.service.ts";
import type { InstantEvalJudgeRouterService } from "./instant-eval-judge-router.service.ts";
import {
  InstantEvalJudgeSpendAppendService,
  type InstantEvalJudgeSpendOutbox,
} from "./instant-eval-judge-spend-append.service.ts";

const defaultLogger: Logger = createLogger("langwatch:instant-eval-judge:judge");

/** The two levels the judge call logs at, injected so a test can read them. */
type InstantEvalJudgeLogger = Pick<Logger, "warn" | "error">;

type InstantEvalJudgeServiceDeps = Readonly<{
  repositories: Pick<InstantEvalJudgeRepositories, "projects" | "usageBilling" | "spend" | "holds">;
  /** LangWatch's own classifier; absent where the deployment holds no key. */
  classifier: InstantEvalClassifierChannel | undefined;
  /** An organization's own decision model, unmetered and uncapped (ADR-182 decision 7). */
  decisionModels: InstantEvalDecisionModelChannel;
  /** Where an own model's provider tokens are written; absent writes nothing (ADR-193). */
  spend?: InstantEvalProviderSpend;
  /** Takes an own model's usage the ledger threw on to the worker; absent, it is only logged. */
  ownModelUsageHandOff?: OwnModelUsageHandOff;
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
  /** Keeps a priced fact the queue did not take, for the worker to append later. */
  spendOutbox: InstantEvalJudgeSpendOutbox;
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
  /** Waits between spend append retries; a test passes one that returns at once. */
  sleep?: (ms: number) => Promise<void>;
}>;

export class InstantEvalJudgeService {
  private readonly logger: InstantEvalJudgeLogger;
  private readonly ownModelUsage: InstantEvalJudgeOwnModelUsageService;
  private readonly admission: InstantEvalJudgeAdmissionService;
  private readonly spendAppend: InstantEvalJudgeSpendAppendService;

  private constructor(private readonly deps: InstantEvalJudgeServiceDeps) {
    this.logger = deps.logger ?? defaultLogger;
    this.spendAppend = InstantEvalJudgeSpendAppendService.create({
      recordSpendPriced: deps.recordSpendPriced,
      outbox: deps.spendOutbox,
      logger: this.logger,
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });
    const { repositories, classifier, isCloud } = deps;
    this.admission = InstantEvalJudgeAdmissionService.create({
      repositories,
      classifier,
      isCloud,
      logger: this.logger,
    });
    this.ownModelUsage = InstantEvalJudgeOwnModelUsageService.create({
      spend: deps.spend,
      handOff: deps.ownModelUsageHandOff,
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
    media,
    route,
    costCeiling,
    requestKey,
    countsTowardBreaker,
    onlineEvaluation,
  }: InstantEvalClassification & {
    requestKey?: string | undefined;
    onlineEvaluation?: InstantEvalJudgeCall["onlineEvaluation"];
  }): Promise<InstantEvalJudgement> {
    const signalArgs = signal ? [signal] : [];
    if (decisionModel) {
      const startedAt = this.deps.now().epochMilliseconds;
      const { providerUsage, ...judgement } = await this.deps.decisionModels.classify(
        { text, questions, decisionModel, media },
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
        onlineEvaluation,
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

  async judge({
    requestKey,
    billedAs,
    spendModel,
    virtualKeyId,
    onlineEvaluation,
    ...call
  }: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer> {
    const { projectId, decisionModel } = call;
    if (decisionModel) {
      const judgement = await this.classifyOnce({ ...call, requestKey, onlineEvaluation });
      return { outcome: "judged", judgement, priceUsd: 0 };
    }
    const admission = await this.admit({
      projectId,
      isRouted: call.route !== undefined,
      checksFreeBudget: billedAs === undefined,
    });
    if (admission.outcome === "refused") return admission;

    const { organizationId, spentNanoUsd, posted } = admission;
    const named = { requestKey, spendModel, virtualKeyId, onlineEvaluation };
    // An uncapped organization, or a paid model call (ADR-252), has no free budget to hold.
    if (spentNanoUsd === undefined) {
      return this.judgeAdmitted({ spend: { organizationId, projectId, billedAs, ...named }, call });
    }
    const capped = { organizationId, spentNanoUsd, posted };
    // Only a routed search call has a whole plan to hold; any other call holds as it sends.
    const isSearch = call.route?.job === "search";
    const planNanoUsd = isSearch ? this.deps.routedSearchCeilingNanoUsd?.(call) : undefined;
    const held = { capped, named };
    const routed = await this.judgeHeld({ ...held, call, planNanoUsd });
    if (planNanoUsd === undefined || routed.outcome === "judged" || !this.deps.classifier) {
      return routed;
    }
    // The plan did not fit, so nothing was sent: the classifier's own worst case may still fit.
    const { route: _route, ...unrouted } = call;
    const answer = await this.judgeHeld({ ...held, call: unrouted });
    return answer.outcome === "judged" ? { ...answer, isRouteDropped: true } : answer;
  }

  /**
   * A capped organization's call under its own hold. With `planNanoUsd` the whole plan is held
   * before its first send, so no send is refused part way (ADR-190 decision 14).
   */
  private async judgeHeld({
    capped,
    named,
    call,
    planNanoUsd,
  }: {
    capped: Parameters<InstantEvalJudgeService["callHoldOf"]>[0];
    /** Who the call is charged to and under which id, beside its organization. */
    named: Pick<
      InstantEvalJudgeSpendTarget,
      "requestKey" | "spendModel" | "virtualKeyId" | "onlineEvaluation"
    >;
    call: InstantEvalClassification;
    planNanoUsd?: number | undefined;
  }): Promise<InstantEvalJudgeAnswer> {
    const { organizationId, spentNanoUsd } = capped;
    const hold = this.callHoldOf(capped);
    // The hold is set to the charge before the priced fact goes, so its spend row releases it.
    const spend = {
      organizationId,
      projectId: call.projectId,
      ...named,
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

    const { inputTokens, outputTokens, costNanoUsd } = judgement;
    const priceUsd = await this.priceAndRecord({
      ...spend,
      inputTokens,
      outputTokens,
      costNanoUsd,
    });
    return { outcome: "judged", judgement, priceUsd };
  }

  /** What every metered call checks before anything is sent; see the admission service. */
  admit(
    input: Parameters<InstantEvalJudgeAdmissionService["admit"]>[0],
  ): Promise<InstantEvalJudgeAdmission> {
    return this.admission.admit(input);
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
        const { organizationId, projectId, spendModel, holdId, beforeRecord, billedAs } = spend;
        const { virtualKeyId, onlineEvaluation } = spend;
        const { inputTokens, outputTokens, costNanoUsd } = error;
        let priceUsd: number;
        try {
          priceUsd = await this.priceAndRecord({
            organizationId,
            projectId,
            holdId,
            beforeRecord,
            inputTokens,
            outputTokens,
            costNanoUsd,
            spendModel,
            billedAs,
            virtualKeyId,
            onlineEvaluation,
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
          outputTokens,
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
   * `model` and `requests` are a routed job's own spend model and count, when it has them;
   * `spendModel` is the caller's public model id, which names the row routed or not.
   */
  async priceAndRecord({
    organizationId,
    projectId,
    requestKey,
    holdId,
    beforeRecord,
    inputTokens,
    outputTokens,
    costNanoUsd,
    model,
    spendModel,
    requests,
    billedAs,
    virtualKeyId,
    onlineEvaluation,
  }: InstantEvalJudgeSpendTarget & {
    inputTokens: number;
    /** What the answer reported; kept on the fact, never priced here. */
    outputTokens?: number | undefined;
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
      outputTokens,
      occurredAt: this.deps.now().epochMilliseconds,
      requests,
      ...this.pricing(),
      routed: routed && { ...routed, model },
      spendModel,
      holdId,
    });
    await beforeRecord?.(priceUsd);
    // The classifier was paid, so a cancelled caller still records.
    await this.spendAppend.append({
      fact: {
        ...fact,
        ...(billedAs ? { billedAs } : {}),
        ...(virtualKeyId ? { virtualKeyId } : {}),
        ...(onlineEvaluation ? { onlineEvaluation } : {}),
      },
    });
    return priceUsd;
  }

  /**
   * A run's or judged query's spend, under the organization its caller resolved: no project
   * placement and no budget is read here, since runs keep their own $1 check (decision 12).
   * A fact neither the queue nor the outbox took throws, so a run's finish retries onto its id.
   */
  async recordSpend({
    organizationId,
    projectId,
    requestId,
    inputTokens,
    outputTokens,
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
      outputTokens,
      occurredAt,
      requests,
      runId,
      holdId,
      ...this.pricing(),
      routed: this.priced(pickInstantEvalRoutedSpend({ costNanoUsd, routedInputTokens })),
    });
    await this.spendAppend.appendOnce({ fact });
  }

  /** The worker's side of a fact kept in the outbox: one append; a throw is retried there. */
  recordKeptSpend(input: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    return this.spendAppend.recordKept(input);
  }

  /** A routed spend is priced from its routed cost at the router's prices; none, as before. */
  private priced(routed: InstantEvalRoutedSpend | undefined) {
    return routed && { ...routed, pricing: this.deps.routePricing };
  }

  private pricing(): { pricing?: InstantEvalPricing } {
    return this.deps.pricing ? { pricing: this.deps.pricing } : {};
  }
}

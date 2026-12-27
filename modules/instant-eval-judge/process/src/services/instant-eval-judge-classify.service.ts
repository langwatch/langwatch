/**
 * Sends one classify to the judge the call names: an own decision model, the router or LangWatch's
 * classifier (ADR-174, ADR-182, ADR-190). It holds no budget and prices nothing.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import {
  instantEvalSkipped,
  type InstantEvalClassification,
  type InstantEvalJudgeCall,
  type InstantEvalJudgement,
  type InstantEvalJudgeRouteRequest,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type {
  InstantEvalClassifierChannel,
  InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalDecisionModelChannel } from "../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalProviderSpend } from "../channels/instant-eval-judge.channels.ts";
import {
  InstantEvalJudgeOwnModelUsageService,
  type OwnModelUsageHandOff,
} from "./instant-eval-judge-own-model-usage.service.ts";
import type { InstantEvalJudgeRouterService } from "./instant-eval-judge-router.service.ts";

export type InstantEvalJudgeClassifyDeps = Readonly<{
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
  /** The route a call with none takes: set only where no hosted classifier could answer it. */
  defaultRoute?: InstantEvalJudgeRouteRequest | undefined;
  mintRequestId: () => string;
  now: () => Instant;
  logger: Pick<Logger, "warn" | "error">;
}>;

export class InstantEvalJudgeClassifyService {
  private readonly ownModelUsage: InstantEvalJudgeOwnModelUsageService;

  static create(deps: InstantEvalJudgeClassifyDeps): InstantEvalJudgeClassifyService {
    return new InstantEvalJudgeClassifyService(deps);
  }

  private constructor(private readonly deps: InstantEvalJudgeClassifyDeps) {
    this.ownModelUsage = InstantEvalJudgeOwnModelUsageService.create({
      spend: deps.spend,
      handOff: deps.ownModelUsageHandOff,
      logger: deps.logger,
      now: deps.now,
      mintRequestId: deps.mintRequestId,
    });
  }

  /**
   * One unmetered classify, the one dispatch `judge` and the Api's `classify` share: an own
   * decision model, else the router for a call with a route (its own or the install's default),
   * else LangWatch's classifier, else a skip.
   */
  async classify({
    projectId,
    text,
    questions,
    signal,
    decisionModel,
    media,
    route = this.deps.defaultRoute,
    costCeiling,
    onLateSpend,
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
        ...(onLateSpend ? { onLateSpend } : {}),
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
}

/**
 * What one call of a draft online evaluation costs: the judge's own route rule and the project's
 * own cost rules, read on every ask and never cached, so a flag or rule change reprices at once.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import {
  estimateInstantEvalRequestTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeRouteRequest,
} from "@langwatch/instant-eval-judge-contract";
import {
  customRateAttributesOf,
  inputAudioUsageAttributesOf,
  isLangWatchJudgeModelId,
  getLangWatchListedCallUsd,
  type ModelCostRate,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { instantEvalJudgePickOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import type { EvaluationJudgeRouteService } from "../../../services/evaluation-judge-route.service.ts";
import type { EvaluationJudgeRoutingService } from "../../../services/evaluation-judge-routing.service.ts";
import {
  estimatedDecisionCallOf,
  JUDGE_BYTES_PER_TOKEN,
  priceEstimateCall,
  type UnpricedDecision,
} from "../rules/online-evaluation-estimate-pricing.rules.ts";
import type { EstimateMedia } from "../rules/online-evaluation-estimate.rules.ts";
import { OnlineEvaluationEstimateRatesService } from "./online-evaluation-estimate-rates.service.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

export type OnlineEvaluationEstimatePricingDeps = Readonly<{
  modelProviders: Pick<
    ModelProviderApi,
    "estimateCost" | "listCosts" | "isManagedProvider" | "resolveDecisionModel"
  >;
  /** The judge's own routing rule, so a call is priced as routed only when it would be. */
  routes: Pick<EvaluationJudgeRouteService, "routingOf">;
  /** Whether the organization has the hosted model; a call to one it has not is never made. */
  judgeRouting: Pick<
    EvaluationJudgeRoutingService,
    "isHostedOff" | "isLangWatchJudgeOn" | "isClassifierOnly"
  >;
  /** What the judge's own route would charge a call, so the estimate matches the charge. */
  judges: Pick<InstantEvalJudgeApi, "routedJudgeEstimate" | "isScenarioJudgeConfigured">;
  projects: Pick<ProjectApi, "findOrganizationId">;
}>;

export class OnlineEvaluationEstimatePricingService {
  static create(deps: OnlineEvaluationEstimatePricingDeps): OnlineEvaluationEstimatePricingService {
    return new OnlineEvaluationEstimatePricingService(deps);
  }

  readonly #rates: OnlineEvaluationEstimateRatesService;

  private constructor(private readonly deps: OnlineEvaluationEstimatePricingDeps) {
    this.#rates = OnlineEvaluationEstimateRatesService.create(deps);
  }

  /** One call of the draft's engine over `textBytes` of text and the files beside it. */
  async priceCall({
    input,
    textBytes,
    media,
  }: {
    input: OnlineEvaluationEstimateInput;
    textBytes: number;
    media: EstimateMedia;
  }): Promise<ReturnType<typeof priceEstimateCall>> {
    const { engine, projectId } = input;
    const rates =
      engine.kind === "llm_judge" && engine.model !== undefined
        ? await this.#rates.readRates({ projectId, model: engine.model })
        : { readable: true as const, rates: [] };
    const routed = await this.#routedOf({ input, textBytes });
    return priceEstimateCall({
      engine,
      textBytes,
      media,
      ...(typeof routed === "string" ? { unpriced: routed } : { routedJudge: routed }),
      priceModelCall: (call) =>
        rates.readable ? this.#priceModelCall({ ...call, rates: rates.rates }) : null,
    });
  }

  /**
   * What the judge would charge this draft's call on the route it would send, or why no price of
   * ours fits it. Undefined for a call the single hosted classifier answers and for an estimate
   * that cannot be read.
   */
  async #routedOf({
    input: { projectId, engine },
    textBytes,
  }: {
    input: OnlineEvaluationEstimateInput;
    textBytes: number;
  }): Promise<
    UnpricedDecision | Readonly<{ priceUsd: number | null; judgedTokens: number }> | undefined
  > {
    if (engine.kind !== "decision") return undefined;
    const call = estimatedDecisionCallOf({ engine, textBytes });
    if (engine.model !== undefined && isLangWatchJudgeModelId(engine.model)) {
      return this.#langWatchJudgeOf({ projectId, model: engine.model, call });
    }
    const chosen = await this.#routeOf({ projectId, model: engine.model, call });
    if (typeof chosen === "string") return chosen;
    try {
      // Asked with no route too: where no hosted classifier answers, the judge gives the call one.
      const estimate = await this.deps.judges.routedJudgeEstimate({ ...chosen, ...call });
      if (estimate.outcome === "unrouted") return undefined;
      return estimate.outcome === "estimated" ? estimate : { ...estimate, priceUsd: null };
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read what the estimated call would be charged; pricing the single call",
      );
      return undefined;
    }
  }

  /**
   * LangWatch Judge (preview) at its listed price, where the organization has it. It is billed the
   * tokens its LLMs report, so its text is counted as theirs, not by the classifier's finer count.
   */
  async #langWatchJudgeOf({
    projectId,
    model,
    call,
  }: {
    projectId: string;
    model: string;
    call: ReturnType<typeof estimatedDecisionCallOf>;
  }): Promise<UnpricedDecision | Readonly<{ priceUsd: number; judgedTokens: number }>> {
    const limits = { ...INSTANT_EVAL_CLASSIFIER_LIMITS, bytesPerInputToken: JUDGE_BYTES_PER_TOKEN };
    const judgedTokens = estimateInstantEvalRequestTokens({ ...call, limits });
    const priceUsd = getLangWatchListedCallUsd({ id: model, inputTokens: judgedTokens });
    const { judgeRouting, judges, projects } = this.deps;
    try {
      const organizationId = await projects.findOrganizationId(projectId);
      const flags = { projectId, organizationId };
      if (await judgeRouting.isHostedOff(flags)) return "hosted_off";
      if (!(await judgeRouting.isLangWatchJudgeOn(flags))) return "hosted_off";
      if (await judgeRouting.isClassifierOnly(flags)) return "hosted_off";
      if (!(await judges.isScenarioJudgeConfigured())) return "hosted_off";
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read whether the organization has LangWatch Judge; pricing the call as if it had",
      );
    }
    return { priceUsd, judgedTokens };
  }

  /** The route by the judge's own rule (ADR-190 decision 18); a read that fails sends none. */
  async #routeOf({
    projectId,
    model,
    call,
  }: {
    projectId: string;
    model: string | undefined;
    call: ReturnType<typeof estimatedDecisionCallOf>;
  }): Promise<UnpricedDecision | Readonly<{ route?: InstantEvalJudgeRouteRequest }>> {
    const pick = model === undefined ? {} : instantEvalJudgePickOf(model);
    try {
      const resolved = await this.deps.modelProviders.resolveDecisionModel({
        projectId,
        ...(pick.decisionModel === undefined ? {} : { model: pick.decisionModel }),
      });
      if (resolved.kind === "own") return "own_model";
      if (resolved.kind === "own_unavailable") return resolved.kind;
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (await this.deps.judgeRouting.isHostedOff({ projectId, organizationId })) {
        return "hosted_off";
      }
      return await this.deps.routes.routingOf({
        isHostedModel: true,
        isRoutable: pick.isRoutable ?? false,
        // The online evaluation editor writes no guardrail: one is edited in its own drawer.
        isGuardrail: false,
        ...call,
        call: { projectId, organizationOf: async () => organizationId },
      });
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read whether the estimated call is routed; estimating it with no route",
      );
      return {};
    }
  }

  /** One call at the project's cost rule for the model, else the catalogue's (0: unknown). */
  #priceModelCall({
    model,
    promptTokens,
    audioTokens,
    completionTokens,
    rates,
  }: {
    model: string;
    promptTokens: number;
    audioTokens: number;
    completionTokens: number;
    rates: readonly ModelCostRate[];
  }): number | null {
    const rule = customRateAttributesOf({ model, rates });
    const attrs = { ...rule, ...inputAudioUsageAttributesOf(audioTokens) };
    const call = { model, promptTokens, completionTokens };
    const cost = this.deps.modelProviders.estimateCost({ attrs, ...call });
    // A rule pricing the call below 0 is ignored, as the call ignores it: spend never drops.
    if (cost < 0) return this.#priceModelCall({ ...call, audioTokens, rates: [] });
    return Object.keys(rule).length > 0 || cost > 0 ? cost : null;
  }
}

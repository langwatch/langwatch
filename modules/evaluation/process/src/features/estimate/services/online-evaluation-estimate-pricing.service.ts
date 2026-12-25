/**
 * What one call of a draft online evaluation costs: the judge's own route rule and the project's
 * own cost rules, read on every ask and never cached, so a flag or rule change reprices at once.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  customRateAttributesOf,
  inputAudioUsageAttributesOf,
  type ModelCostRate,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { instantEvalJudgePickOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import type { EvaluationJudgeRouteChoiceService } from "../../../services/evaluation-judge-route-choice.service.ts";
import {
  estimatedDecisionCallOf,
  estimatedJudgeCallOf,
  priceEstimateCall,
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
  routes: Pick<EvaluationJudgeRouteChoiceService, "findRoute">;
  /** What the judge's own route would charge a call, so the estimate matches the charge. */
  judges: Pick<InstantEvalJudgeApi, "routedJudgeEstimate">;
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
      isRouted: routed.job === "search",
      isOwnModel: routed.job === "own",
      routedJudge: routed.job === "llm_judge" ? routed.estimate : undefined,
      priceModelCall: (call) =>
        rates.readable ? this.#priceModelCall({ ...call, rates: rates.rates }) : null,
    });
  }

  /**
   * The route the judge would send this draft's call on (ADR-190 decisions 10 and 14), and for
   * the `llm_judge` route what it would charge. A read that fails answers no route, which keeps
   * the single call's price.
   */
  async #routedOf({
    input: { projectId, engine },
    textBytes,
  }: {
    input: OnlineEvaluationEstimateInput;
    textBytes: number;
  }): Promise<
    | Readonly<{ job: "search" }>
    | Readonly<{ job: "own" }>
    | Readonly<{
        job: "llm_judge";
        estimate: Readonly<{ priceUsd: number; judgedTokens: number }> | undefined;
      }>
    | Readonly<{ job?: undefined }>
  > {
    if (engine.kind !== "decision") return {};
    const pick = engine.model === undefined ? {} : instantEvalJudgePickOf(engine.model);
    const call = estimatedDecisionCallOf({ engine, textBytes });
    try {
      const resolved = await this.deps.modelProviders.resolveDecisionModel({
        projectId,
        ...(pick.decisionModel === undefined ? {} : { model: pick.decisionModel }),
      });
      // The organization's own model is billed by its provider: never priced at our hosted rate.
      if (resolved.kind !== "langwatch") return { job: "own" };
      const route = await this.deps.routes.findRoute({
        projectId,
        organizationOf: () => this.deps.projects.findOrganizationId(projectId),
        resolved,
        isRoutable: pick.isRoutable ?? false,
        isGuardrail: false,
        ...call,
      });
      if (route?.job === "llm_judge") {
        const estimate = await this.deps.judges.routedJudgeEstimate({
          route,
          ...estimatedJudgeCallOf({ engine, textBytes }),
        });
        return {
          job: "llm_judge",
          estimate: estimate.outcome === "estimated" ? estimate : undefined,
        };
      }
      // The search route takes yes or no questions only; the draft says whether it asks only those.
      return route?.job === "search" && engine.isYesNoOnly ? { job: "search" } : {};
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the estimated call is routed; pricing the single call",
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

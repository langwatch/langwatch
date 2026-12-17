/**
 * What one call of a draft online evaluation costs: the judge's own route rule and the project's
 * own cost rules, read on every ask and never cached, so a flag or rule change reprices at once.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  customRateAttributesOf,
  type ModelCostRate,
  type ModelProviderApi,
  modelCostRatesOf,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { instantEvalJudgePickOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import type { EvaluationJudgeRouteChoiceService } from "../../execution/services/evaluation-judge-route-choice.service.ts";
import {
  estimatedDecisionCallOf,
  estimatedJudgeCallOf,
  priceEstimateCall,
} from "../rules/online-evaluation-estimate-pricing.rules.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

export type OnlineEvaluationEstimatePricingDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "estimateCost" | "listCosts" | "resolveDecisionModel">;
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

  private constructor(private readonly deps: OnlineEvaluationEstimatePricingDeps) {}

  /** One call of the draft's engine over `textBytes` of text. */
  async priceCall({
    input,
    textBytes,
  }: {
    input: OnlineEvaluationEstimateInput;
    textBytes: number;
  }): Promise<ReturnType<typeof priceEstimateCall>> {
    const { engine, projectId } = input;
    const isModelNamed = engine.kind === "llm_judge" && engine.model !== undefined;
    const rates = isModelNamed ? await this.#projectRates(projectId) : [];
    const routed = await this.#routedOf({ input, textBytes });
    return priceEstimateCall({
      engine,
      textBytes,
      isRouted: routed.job === "search",
      isOwnModel: routed.job === "own",
      routedJudge: routed.job === "llm_judge" ? routed.estimate : undefined,
      priceModelCall: (call) => (rates === null ? null : this.#priceModelCall({ ...call, rates })),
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

  /**
   * One call at the project's own cost rule for the model, else at the catalogue rate. A
   * catalogue price of 0 means the catalogue does not know the model.
   */
  #priceModelCall({
    model,
    promptTokens,
    completionTokens,
    rates,
  }: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    rates: readonly ModelCostRate[];
  }): number | null {
    const attrs = customRateAttributesOf({ model, rates });
    const providers = this.deps.modelProviders;
    const cost = providers.estimateCost({ attrs, model, promptTokens, completionTokens });
    return Object.keys(attrs).length > 0 || cost > 0 ? cost : null;
  }

  /**
   * The project's cost rules, or null when they cannot be read: a rule may name the model, so
   * the catalogue price could be wrong and the call is left unpriced, as the judge leaves it.
   */
  async #projectRates(projectId: string): Promise<ModelCostRate[] | null> {
    try {
      return modelCostRatesOf(await this.deps.modelProviders.listCosts({ projectId }));
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read the project's cost rules for the online evaluation estimate; unpriced",
      );
      return null;
    }
  }
}

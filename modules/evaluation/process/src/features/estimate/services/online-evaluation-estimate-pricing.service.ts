/**
 * What one call of a draft online evaluation costs: the judge's own route rule and the project's
 * own cost rules, read on every ask and never cached, so a flag or rule change reprices at once.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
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
  priceEstimateCall,
} from "../rules/online-evaluation-estimate-pricing.rules.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

export type OnlineEvaluationEstimatePricingDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "estimateCost" | "listCosts" | "resolveDecisionModel">;
  /** The judge's own routing rule, so a call is priced as routed only when it would be. */
  routes: Pick<EvaluationJudgeRouteChoiceService, "findRoute">;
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
    return priceEstimateCall({
      engine,
      textBytes,
      isRouted: await this.#isRouted({ input, textBytes }),
      priceModelCall: (call) => (rates === null ? null : this.#priceModelCall({ ...call, rates })),
    });
  }

  /**
   * Whether the judge would send this draft's call on the search route (ADR-190 decision 14). A
   * read that fails answers no, which keeps the single call's price.
   */
  async #isRouted({
    input: { projectId, engine },
    textBytes,
  }: {
    input: OnlineEvaluationEstimateInput;
    textBytes: number;
  }): Promise<boolean> {
    if (engine.kind !== "decision" || !engine.isYesNoOnly) return false;
    const pick = engine.model === undefined ? {} : instantEvalJudgePickOf(engine.model);
    try {
      const route = await this.deps.routes.findRoute({
        projectId,
        organizationOf: () => this.deps.projects.findOrganizationId(projectId),
        resolved: await this.deps.modelProviders.resolveDecisionModel({
          projectId,
          ...(pick.decisionModel === undefined ? {} : { model: pick.decisionModel }),
        }),
        isRoutable: pick.isRoutable ?? false,
        isGuardrail: false,
        ...estimatedDecisionCallOf({ engine, textBytes }),
      });
      return route?.job === "search";
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the estimated call is routed; pricing the single call",
      );
      return false;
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

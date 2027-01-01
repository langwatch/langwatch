/** The project's own cost rules, as a judge call is priced ahead of the catalogue (ADR-236). */
import {
  type ModelCost,
  type ModelCostRate,
  modelCostRatesOf,
} from "@langwatch/model-provider-contract";
import type { Logger } from "@langwatch/observability";

/** The project's stored cost rules, read to price the call ahead of the catalogue. */
export interface JudgeCostRules {
  listCosts(input: { projectId: string }): Promise<ModelCost[]>;
}

export type JudgeProjectRates = { readable: true; rates: ModelCostRate[] } | { readable: false };

export class ModelProviderJudgeRatesService {
  private constructor(private readonly deps: { costRules: JudgeCostRules; logger: Logger }) {}

  static create(deps: {
    costRules: JudgeCostRules;
    logger: Logger;
  }): ModelProviderJudgeRatesService {
    return new ModelProviderJudgeRatesService(deps);
  }

  /**
   * An unreadable rule set leaves the call unpriced, never failed: a project rule may name the
   * model, and the catalogue price would then be wrong.
   */
  async ofProject(projectId: string): Promise<JudgeProjectRates> {
    try {
      const costs = await this.deps.costRules.listCosts({ projectId });
      return { readable: true, rates: modelCostRatesOf(costs) };
    } catch (error) {
      this.deps.logger.warn(
        { projectId, error },
        "custom model costs unreadable; judge call unpriced",
      );
      return { readable: false };
    }
  }
}

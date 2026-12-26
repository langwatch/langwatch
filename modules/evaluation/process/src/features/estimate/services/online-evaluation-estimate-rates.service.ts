import {
  type ModelCostRate,
  type ModelProviderApi,
  modelCostRatesOf,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:evaluation:online-estimate");

type OnlineEvaluationEstimateRatesDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "listCosts" | "isManagedProvider">;
  projects: Pick<ProjectApi, "findOrganizationId">;
}>;

type EstimateRates = { readable: true; rates: ModelCostRate[] } | { readable: false };

/** The project cost rules an LLM judge's estimate prices by, as the call itself would. */
export class OnlineEvaluationEstimateRatesService {
  static create(deps: OnlineEvaluationEstimateRatesDeps): OnlineEvaluationEstimateRatesService {
    return new OnlineEvaluationEstimateRatesService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationEstimateRatesDeps) {}

  /**
   * The project's cost rules, or unreadable: a rule may name the model, so the catalogue price
   * could be wrong and the call is left unpriced, as the judge leaves it. None on a provider
   * LangWatch supplies, which charges the catalogue price.
   */
  async readRates({
    projectId,
    model,
  }: {
    projectId: string;
    model: string;
  }): Promise<EstimateRates> {
    try {
      const rates = modelCostRatesOf(await this.deps.modelProviders.listCosts({ projectId }));
      if (rates.length === 0) return { readable: true, rates };
      const managed = await this.#runsOnManagedProvider({ projectId, model });
      return { readable: true, rates: managed ? [] : rates };
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read the project's cost rules for the online evaluation estimate; unpriced",
      );
      return { readable: false };
    }
  }

  async #runsOnManagedProvider({
    projectId,
    model,
  }: {
    projectId: string;
    model: string;
  }): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    const provider = model.split("/")[0] ?? "";
    return this.deps.modelProviders.isManagedProvider({ organizationId, provider });
  }
}

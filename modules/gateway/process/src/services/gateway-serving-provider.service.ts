import type { ModelProviderApi, ModelProviderExecution } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:gateway:serving-provider");

/** Mirrors `providerServesModel` of the model-provider module's execution service. */
function listsModel({
  provider,
  model,
}: {
  provider: ModelProviderExecution;
  model: string;
}): boolean {
  const custom = [...provider.customModels, ...provider.customEmbeddingsModels];
  return (
    provider.models?.includes(model) === true ||
    provider.embeddingsModels?.includes(model) === true ||
    custom.some(({ id }) => id === model)
  );
}

/** Which of a project's provider rows a model call runs on, as budgets for one provider name it. */
export class GatewayServingProviderService {
  static create(input: {
    /** Absent where no provider rows are composed: no call then names its provider. */
    providerRows:
      | Pick<ModelProviderApi, "findRowServingModel" | "getExecutionProviders">
      | undefined;
  }): GatewayServingProviderService {
    return new GatewayServingProviderService(input);
  }

  private constructor(
    private readonly deps: {
      providerRows:
        | Pick<ModelProviderApi, "findRowServingModel" | "getExecutionProviders">
        | undefined;
    },
  ) {}

  /** The row execution picks: the project's own when it lists the model, else another that does. */
  async servingProviderId({
    projectId,
    model,
  }: {
    projectId: string;
    model: string;
  }): Promise<string> {
    const rows = this.deps.providerRows;
    const [provider = "", ...rest] = model.split("/");
    const modelName = rest.join("/");
    if (!rows || !provider || !modelName) return "";
    if (provider.startsWith("mp_")) return provider;
    const selected = (await rows.getExecutionProviders({ projectId }))[provider];
    if (!selected) return "";
    if (listsModel({ provider: selected, model: modelName })) return selected.id ?? "";
    const serving = await rows.findRowServingModel({ projectId, provider, model: modelName });
    return serving?.id ?? selected.id ?? "";
  }

  /** The same row for a spend already made: "" when it cannot be looked up. */
  async servingProviderIdOfSpend(input: { projectId: string; model: string }): Promise<string> {
    try {
      return await this.servingProviderId(input);
    } catch (error) {
      const { projectId, model } = input;
      // The spend still lands under every budget that covers all providers.
      logger.warn({ projectId, model, error }, "provider usage could not name its provider row");
      return "";
    }
  }
}

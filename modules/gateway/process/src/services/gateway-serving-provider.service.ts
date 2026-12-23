import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:gateway:serving-provider");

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

  /** The row the execution path would pick: the one serving the model, else the provider's. */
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
    try {
      const serving = await rows.findRowServingModel({ projectId, provider, model: modelName });
      if (serving) return serving.id;
      const providers = await rows.getExecutionProviders({ projectId });
      return providers[provider]?.id ?? "";
    } catch (error) {
      // The spend still lands under every budget that covers all providers.
      logger.warn({ projectId, model, error }, "provider usage could not name its provider row");
      return "";
    }
  }
}

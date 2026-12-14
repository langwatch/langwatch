import type { ModelProviderApi, ModelProviderExecution } from "@langwatch/model-provider-contract";
import {
  CLUSTERING_ERROR_CODES,
  ClusteringError,
  TopicClusteringModels,
  type TopicClusteringModelCall,
} from "@langwatch/topic-contract";

const CLUSTERING_LLM_FEATURE_KEY = "analytics.topic_clustering_llm";
const CLUSTERING_EMBEDDINGS_FEATURE_KEY = "analytics.topic_clustering_embeddings";

const notConfigured = (message: string): ClusteringError =>
  new ClusteringError(CLUSTERING_ERROR_CODES.MODEL_NOT_CONFIGURED, message);

type TopicClusteringModelProviders = Pick<
  ModelProviderApi,
  "resolveModelForFeature" | "getExecutionProviders" | "prepareLangevalsExecution"
>;

/** The project's own model cascade, read through Model Provider (main's execution adapter). */
export class ModelProviderTopicClusteringModelsService extends TopicClusteringModels<ModelProviderExecution> {
  static create(options: {
    modelProviders: TopicClusteringModelProviders;
  }): ModelProviderTopicClusteringModelsService {
    return new ModelProviderTopicClusteringModelsService(options.modelProviders);
  }

  private constructor(private readonly modelProviders: TopicClusteringModelProviders) {
    super();
  }

  resolveClusteringModel(projectId: string): Promise<{ model: string }> {
    return this.modelProviders.resolveModelForFeature({
      projectId,
      featureKey: CLUSTERING_LLM_FEATURE_KEY,
    });
  }

  findExecutionProviders(projectId: string): Promise<Record<string, ModelProviderExecution>> {
    return this.modelProviders.getExecutionProviders({ projectId });
  }

  async resolveEmbeddingsModel(
    projectId: string,
  ): Promise<{ model: string; modelProvider: ModelProviderExecution }> {
    const resolved = await this.modelProviders.resolveModelForFeature({
      projectId,
      featureKey: CLUSTERING_EMBEDDINGS_FEATURE_KEY,
    });
    const provider = resolved.model.split("/")[0];
    if (!provider) throw notConfigured("Embeddings provider not set");

    const modelProvider = (await this.findExecutionProviders(projectId))[provider];
    if (!modelProvider) {
      throw notConfigured(`Embeddings model provider ${provider} not found`);
    }
    return { model: resolved.model, modelProvider };
  }

  /** A call to a bound host goes through nlpgo's proxy, with the headers langevals needs for it. */
  prepareModelCall(params: {
    model: string;
    modelProvider: ModelProviderExecution;
    projectId: string;
  }): Promise<TopicClusteringModelCall> {
    return this.modelProviders.prepareLangevalsExecution({
      model: params.model,
      projectId: params.projectId,
    });
  }
}

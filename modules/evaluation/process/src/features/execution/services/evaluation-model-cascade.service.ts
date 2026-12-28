import type { EvaluationModelLookup } from "@langwatch/evaluation-contract";
import { HandledError } from "@langwatch/handled-error";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";

/** The refusals that say a feature has no model it may call. */
const NO_MODEL_CODES: readonly string[] = ["model_not_configured", "model_restricted_for_feature"];

type CascadeModelProviders = Pick<
  ModelProviderApi,
  "findResolvedDefault" | "resolveModelForFeature"
>;

/** The model the project's cascade resolves for one feature, or none when nothing is set. */
export class EvaluationModelCascadeService {
  private constructor(private readonly modelProviders: CascadeModelProviders) {}

  static create(modelProviders: CascadeModelProviders): EvaluationModelCascadeService {
    return new EvaluationModelCascadeService(modelProviders);
  }

  async findModelForFeature(input: EvaluationModelLookup): Promise<string | null> {
    const resolved = await this.modelProviders.findResolvedDefault({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });

    return resolved?.model ?? null;
  }

  /** The model a call for the feature runs on, which passes over defaults it may not use. */
  async findModelToCall(input: EvaluationModelLookup): Promise<string | null> {
    try {
      const resolved = await this.modelProviders.resolveModelForFeature({
        projectId: input.projectId,
        featureKey: input.featureKey,
      });
      return resolved.model;
    } catch (error) {
      if (HandledError.isHandled(error) && NO_MODEL_CODES.includes(error.code)) return null;
      throw error;
    }
  }
}

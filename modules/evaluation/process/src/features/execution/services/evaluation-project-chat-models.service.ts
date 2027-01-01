/**
 * The chat models a project can call, as one choice of a judge's model reads them: its providers
 * are read once, however many models are asked about, as a check can run on every trace.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { HandledError } from "@langwatch/handled-error";
import {
  isInstantEvalJudgedModelId,
  isShutDownFor,
  type ModelProviderApi,
  type ModelProviderExecution,
  ownChatModelsOf,
} from "@langwatch/model-provider-contract";

type EvaluationProjectChatModelsDeps = Readonly<{
  models: Pick<ModelProviderApi, "assertEvaluatorModelEnabled" | "getExecutionProviders">;
  projectId: string;
}>;

/** One is made for each choice, so that a provider switched off counts from the next one. */
export class EvaluationProjectChatModelsService {
  static create(deps: EvaluationProjectChatModelsDeps): EvaluationProjectChatModelsService {
    return new EvaluationProjectChatModelsService(deps);
  }

  private read: Promise<Record<string, ModelProviderExecution>> | undefined;

  private constructor(private readonly deps: EvaluationProjectChatModelsDeps) {}

  /** A small chat model of each provider the project switched on with its own key, best first. */
  async findOwn(): Promise<string[]> {
    return ownChatModelsOf(await this.providers());
  }

  /** Whether a chat model still answers and one of the project's providers serves it. */
  async canCall(model: string): Promise<boolean> {
    if (!model || isInstantEvalJudgedModelId(model)) return false;
    const providers = await this.providers();
    if (isShutDownFor({ model, providers })) return false;
    const { models, projectId } = this.deps;
    try {
      await models.assertEvaluatorModelEnabled({ projectId, model, providers });
      return true;
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "evaluator_config_error") return false;
      throw error;
    }
  }

  private providers(): Promise<Record<string, ModelProviderExecution>> {
    const { models, projectId } = this.deps;
    return (this.read ??= models.getExecutionProviders({ projectId }));
  }
}

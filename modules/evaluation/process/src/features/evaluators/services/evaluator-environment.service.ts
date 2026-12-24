import type { EvaluationServerConfig } from "@langwatch/evaluation-contract";

/** The evaluator variables main read from the environment, from this module's declared config. */
export class EvaluatorEnvironmentService {
  static create({
    config,
    openAiApiKey,
    azureContentSafetyKey,
  }: {
    config: Pick<
      EvaluationServerConfig,
      "azureContentSafetyEndpoint" | "enablePresidio" | "enableLingua" | "nlpServiceUrl"
    >;
    openAiApiKey: string | undefined;
    azureContentSafetyKey: string | undefined;
  }): EvaluatorEnvironmentService {
    return new EvaluatorEnvironmentService({
      OPENAI_API_KEY: openAiApiKey,
      AZURE_CONTENT_SAFETY_ENDPOINT: config.azureContentSafetyEndpoint,
      AZURE_CONTENT_SAFETY_KEY: azureContentSafetyKey,
      LANGWATCH_ENABLE_PRESIDIO: config.enablePresidio,
      LANGWATCH_ENABLE_LINGUA: config.enableLingua,
      LANGWATCH_NLP_SERVICE: config.nlpServiceUrl,
    });
  }

  private constructor(private readonly values: Readonly<Record<string, string | undefined>>) {}

  read(): Readonly<Record<string, string | undefined>> {
    return this.values;
  }
}

import { azureSafetyKeysOf, type ModelProviderApi } from "@langwatch/model-provider-contract";

/**
 * Azure Content Safety credentials, solely from the project's `azure_safety`
 * model provider: there is no environment fallback.
 * @see specs/evaluators/azure-safety-byok-gating.feature
 */
export class AzureSafetyCredentialsService {
  static create(
    modelProviders: Pick<ModelProviderApi, "getExecutionProviders">,
  ): AzureSafetyCredentialsService {
    return new AzureSafetyCredentialsService(modelProviders);
  }

  private constructor(
    private readonly modelProviders: Pick<ModelProviderApi, "getExecutionProviders">,
  ) {}

  async resolveForTenant(input: {
    tenantId: string;
  }): Promise<EvaluationAzureSafetyCredentialsResolution> {
    const providers = await this.modelProviders.getExecutionProviders({
      projectId: input.tenantId,
    });
    const credentials = azureSafetyKeysOf(providers);
    return credentials ? { kind: "configured", credentials } : { kind: "unconfigured" };
  }
}

/**
 * The tenant's Azure Safety provider credentials, or that none is configured (the evaluation is
 * skipped).
 */
export type EvaluationAzureSafetyCredentialsResolution =
  | Readonly<{ kind: "configured"; credentials: Record<string, string> }>
  | Readonly<{ kind: "unconfigured" }>;

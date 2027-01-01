import {
  type ModelProviderApi,
  type ModelCostEstimateInput,
  type ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";

export class TestModelProviderService implements ModelProviderApi {
  countUsage(): Promise<{ providers: string[] }> {
    return Promise.resolve({ providers: [] });
  }

  countDefaultsByModel(): Promise<never[]> {
    return Promise.resolve([]);
  }

  findOpsFactsForOrganization(): Promise<never[]> {
    return Promise.resolve([]);
  }

  countEnabledInScopes(): Promise<number> {
    return Promise.resolve(0);
  }

  countInOrganization(): Promise<number> {
    return Promise.resolve(0);
  }

  findEnabledProviderKeysInScopes(): Promise<string[]> {
    return Promise.resolve([]);
  }

  getCustomKeys(): Promise<never> {
    return Promise.reject(new Error("Not used by Trace tests."));
  }

  getGatewayCustomKeys(): Promise<never> {
    return Promise.reject(new Error("Not used by Trace tests."));
  }

  getGatewayKeysEpoch(): string {
    throw new Error("Not used by Trace tests.");
  }

  readonly costInputs: ModelCostEstimateInput[] = [];

  constructor(private readonly cost = 0) {}

  estimateCost(input: ModelCostEstimateInput): number {
    this.costInputs.push(input);
    return this.cost;
  }

  listForProjectWithServedModels(): Promise<[]> {
    return Promise.resolve([]);
  }

  listForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  findAllAccessibleForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  listForOrganization(): Promise<[]> {
    return Promise.resolve([]);
  }

  getForProject(): Promise<Record<string, never>> {
    return Promise.resolve({});
  }

  findProviderForProject(): Promise<null> {
    return Promise.resolve(null);
  }

  findRowServingModel(): Promise<null> {
    return Promise.resolve(null);
  }

  getExecutionProviders(): Promise<Record<string, never>> {
    return Promise.resolve({});
  }

  prepareExecution(): Promise<Record<string, string>> {
    return Promise.resolve({});
  }
  prepareLangevalsExecution(): Promise<{
    parameters: Record<string, string>;
    headers: Record<string, string>;
  }> {
    return Promise.resolve({ parameters: {}, headers: {} });
  }
  assertEvaluatorModelEnabled(): Promise<void> {
    return Promise.resolve();
  }
  prepareEvaluatorModelEnv(): Promise<{
    env: Record<string, string>;
    headers: Record<string, string>;
  }> {
    return Promise.resolve({ env: {}, headers: {} });
  }

  runPlaygroundCompletion(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  generateStructured(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }
  embedTexts(): Promise<never> {
    throw new Error("Not used by these tests.");
  }
  judgeStructured(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }
  generateText(): Promise<never> {
    throw new Error("Not used by trace tests.");
  }

  upsert(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  delete(): Promise<void> {
    return Promise.resolve();
  }

  validateApiKey(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  testConnection(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({
      outcome: "unchecked",
      valid: true,
      reason: "provider_not_probeable",
    });
  }

  getCodexStatus(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  refreshCodexForGateway(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  isManagedProvider(): boolean {
    return false;
  }

  getDefaultSnapshot(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  getInheritedValues(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  findResolvedDefault(): Promise<null> {
    return Promise.resolve(null);
  }

  resolveModelForFeature(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  resolveDecisionModel(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  listDecisionModelsForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  listDecisionModelsForScopes(): Promise<[]> {
    return Promise.resolve([]);
  }

  findAlternateModel(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  setDefault(): Promise<void> {
    return Promise.resolve();
  }

  saveDefaultConfig(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  assertApiKeyMayWriteDefaultScopes(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  findDefaultConfig(): Promise<null> {
    return Promise.resolve(null);
  }

  deleteDefaultConfig(): Promise<void> {
    return Promise.resolve();
  }

  listCosts(): Promise<[]> {
    return Promise.resolve([]);
  }

  listCostsWithCatalogue(): Promise<[]> {
    return Promise.resolve([]);
  }

  upsertCost(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  deleteCost(): Promise<void> {
    return Promise.resolve();
  }

  applyCodexCodingDefaults(): Promise<void> {
    return Promise.resolve();
  }

  translate(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  upsertUnattributed(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  createUnattributed(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  validateStoredKey(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({
      outcome: "unchecked",
      valid: true,
      reason: "provider_not_probeable",
    });
  }

  startCodexDeviceSignIn(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  completeCodexDeviceSignIn(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  getDefaultSnapshotUnattributed(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  findModelLimits(): null {
    return null;
  }

  previewCostRuleMatchingSpans(): Promise<never> {
    throw new Error("Not used by Trace tests.");
  }

  platformProviderChain(): Promise<[]> {
    return Promise.resolve([]);
  }

  privateEndpointBindingsForOrganization(): Promise<never> {
    return Promise.reject(
      new Error("privateEndpointBindingsForOrganization is not used by Trace tests."),
    );
  }

  privateEndpointBindingsForProject(): Promise<never> {
    return Promise.reject(
      new Error("privateEndpointBindingsForProject is not used by Trace tests."),
    );
  }

  privateEndpointScopeForProject(): Promise<never> {
    return Promise.reject(new Error("privateEndpointScopeForProject is not used by Trace tests."));
  }

  privateEndpointsHeadersForProject(): Promise<never> {
    return Promise.reject(
      new Error("privateEndpointsHeadersForProject is not used by Trace tests."),
    );
  }

  listPrivateEndpointsForOrganization(): Promise<never> {
    return Promise.reject(
      new Error("listPrivateEndpointsForOrganization is not used by Trace tests."),
    );
  }

  listPrivateEndpointsForStaff(): Promise<never> {
    return Promise.reject(new Error("listPrivateEndpointsForStaff is not used by Trace tests."));
  }

  bindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("bindPrivateEndpointHostname is not used by Trace tests."));
  }

  rebindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("rebindPrivateEndpointHostname is not used by Trace tests."));
  }

  unbindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("unbindPrivateEndpointHostname is not used by Trace tests."));
  }

  registerPrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("registerPrivateEndpoint is not used by Trace tests."));
  }

  updatePrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("updatePrivateEndpoint is not used by Trace tests."));
  }

  removePrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("removePrivateEndpoint is not used by Trace tests."));
  }
}

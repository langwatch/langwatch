import {
  type ModelProviderApi,
  type ModelProviderCredentialVerdict,
  type ModelProviderSummary,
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
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  getGatewayCustomKeys(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  getGatewayKeysEpoch(): string {
    throw new Error("Not used by Workflow tests.");
  }

  constructor(private readonly providers: Record<string, ModelProviderSummary> = {}) {}

  listForProjectWithServedModels(): Promise<[]> {
    return Promise.resolve([]);
  }

  listForProject(): Promise<ModelProviderSummary[]> {
    return Promise.resolve(Object.values(this.providers));
  }

  findAllAccessibleForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  listForOrganization(): Promise<ModelProviderSummary[]> {
    return Promise.resolve(Object.values(this.providers));
  }

  getForProject(): Promise<Record<string, ModelProviderSummary>> {
    return Promise.resolve(this.providers);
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
    throw new Error("Not used by Workflow tests.");
  }

  generateStructured(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }
  embedTexts(): Promise<never> {
    throw new Error("Not used by these tests.");
  }
  judgeStructured(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  generateText(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  platformProviderChain(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  findProviderForProject(): Promise<null> {
    return Promise.resolve(null);
  }

  findRowServingModel(): Promise<null> {
    return Promise.resolve(null);
  }

  findResolvedDefault(): Promise<null> {
    return Promise.resolve(null);
  }

  resolveModelForFeature(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  resolveDecisionModel(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  listDecisionModelsForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  listDecisionModelsForScopes(): Promise<[]> {
    return Promise.resolve([]);
  }

  findAlternateModel(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  findDefaultConfig(): Promise<null> {
    return Promise.resolve(null);
  }

  upsert(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  validateApiKey(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  getCodexStatus(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  refreshCodexForGateway(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  getDefaultSnapshot(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  getInheritedValues(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  saveDefaultConfig(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  assertApiKeyMayWriteDefaultScopes(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  upsertCost(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  translate(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  delete(): Promise<void> {
    return Promise.resolve();
  }

  testConnection(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({
      outcome: "unchecked",
      valid: true,
      reason: "provider_not_probeable",
    });
  }

  isManagedProvider(): boolean {
    return false;
  }

  setDefault(): Promise<void> {
    return Promise.resolve();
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

  deleteCost(): Promise<void> {
    return Promise.resolve();
  }

  estimateCost(): number {
    return 0;
  }

  upsertUnattributed(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  createUnattributed(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  validateStoredKey(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({
      outcome: "unchecked",
      valid: true,
      reason: "provider_not_probeable",
    });
  }

  startCodexDeviceSignIn(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  completeCodexDeviceSignIn(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  getDefaultSnapshotUnattributed(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  findModelLimits(): null {
    return null;
  }

  previewCostRuleMatchingSpans(): Promise<never> {
    throw new Error("Not used by Workflow tests.");
  }

  applyCodexCodingDefaults(): Promise<void> {
    return Promise.resolve();
  }

  privateEndpointBindingsForOrganization(): Promise<[]> {
    return Promise.resolve([]);
  }

  privateEndpointBindingsForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  privateEndpointScopeForProject(): Promise<{ kind: "unbound" }> {
    return Promise.resolve({ kind: "unbound" });
  }

  privateEndpointsHeadersForProject(): Promise<Record<string, string>> {
    return Promise.resolve({});
  }

  listPrivateEndpointsForOrganization(): Promise<[]> {
    return Promise.resolve([]);
  }

  listPrivateEndpointsForStaff(): Promise<[]> {
    return Promise.resolve([]);
  }

  bindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  rebindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  unbindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  registerPrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  updatePrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }

  removePrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("Not used by Workflow tests."));
  }
}

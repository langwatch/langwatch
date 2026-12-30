import {
  CodingAgentProjectionPersistence,
  type CodingAgentSessionLookup,
} from "@langwatch/coding-agent-contract";
import type { GithubApi } from "@langwatch/github-contract";
import {
  type ModelProviderApi,
  type ModelCostEstimateInput,
  type ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";
import { TraceCanonicalisationService } from "@langwatch/trace-contract";
import {
  type CodingAgentProcessingPipelineDeps,
  EventingCodingAgentProcessingAdapter,
} from "../../eventing/coding-agent-processing.pipeline.ts";
import { MemoryCodingAgentSessionFoldCacheRepository } from "../../repositories/memory/memory.coding-agent.repositories.ts";
import { MemorySessionContextMemoRepository } from "../../repositories/memory/memory.session-context-memo.repository.ts";
import type { CodingAgentCostMetrics } from "../../services/coding-agent-cost-metrics.service.ts";
import { TestClock, createTestProjects } from "./coding-agent.fixture.ts";

class NoopCostMetrics implements CodingAgentCostMetrics {
  recordComputed(): void {}

  recordReported(): void {}
}

class NoopCodingAgentProjectionPersistence extends CodingAgentProjectionPersistence {
  storeSession(): Promise<void> {
    return Promise.resolve();
  }

  storeSessionBatch(): Promise<void> {
    return Promise.resolve();
  }

  loadSessionWithApplied(): Promise<CodingAgentSessionLookup> {
    return Promise.resolve({ kind: "miss" });
  }

  appendTraceSessions(): Promise<void> {
    return Promise.resolve();
  }

  appendMetricSeries(): Promise<void> {
    return Promise.resolve();
  }

  appendSessionEvents(): Promise<void> {
    return Promise.resolve();
  }

  deleteSession(): Promise<void> {
    return Promise.resolve();
  }
}

class TestTraceCanonicalisationService extends TraceCanonicalisationService {
  canonicalizeSpanAttributes() {
    return { attributes: {}, events: [], appliedRules: [] };
  }

  canonicalizeLogRecord() {
    return { attributes: {}, appliedRules: [] };
  }

  extractMessageText(): null {
    return null;
  }

  deriveClaudeRequestContent() {
    return { messages: null, toolResults: [] };
  }

  deriveClaudeResponseContent() {
    return {
      assistantText: null,
      assistantOutput: null,
      sessionTitle: null,
    };
  }

  classifyClaudeCall() {
    return { conversational: false, cacheWritesLongLived: false };
  }
}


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
    return Promise.reject(new Error("Not used by Coding Agent tests."));
  }

  getGatewayCustomKeys(): Promise<never> {
    return Promise.reject(new Error("Not used by Coding Agent tests."));
  }

  getGatewayKeysEpoch(): string {
    throw new Error("Not used by Coding Agent tests.");
  }

  constructor(
    private readonly estimate: (input: ModelCostEstimateInput) => number = () => 0,
    private readonly priced: (model: string) => boolean = () => true,
  ) {}

  estimateCost(input: ModelCostEstimateInput): number {
    return this.estimate(input);
  }

  isModelPriced(model: string): boolean {
    return this.priced(model);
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
    throw new Error("Not used by Coding Agent tests.");
  }

  generateStructured(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }
  embedTexts(): Promise<never> {
    throw new Error("Not used by these tests.");
  }
  judgeStructured(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }
  generateText(): Promise<never> {
    throw new Error("Not used by coding-agent tests.");
  }

  platformProviderChain(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  upsert(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  delete(): Promise<void> {
    return Promise.resolve();
  }

  validateApiKey(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  testConnection(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({
      outcome: "unchecked",
      valid: true,
      reason: "provider_not_probeable",
    });
  }

  getCodexStatus(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  refreshCodexForGateway(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  isManagedProvider(): boolean {
    return false;
  }

  getDefaultSnapshot(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  getInheritedValues(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  findResolvedDefault(): Promise<null> {
    return Promise.resolve(null);
  }

  resolveModelForFeature(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  resolveDecisionModel(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  listDecisionModelsForProject(): Promise<[]> {
    return Promise.resolve([]);
  }

  listDecisionModelsForScopes(): Promise<[]> {
    return Promise.resolve([]);
  }

  findAlternateModel(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  setDefault(): Promise<void> {
    return Promise.resolve();
  }

  saveDefaultConfig(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  assertApiKeyMayWriteDefaultScopes(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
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
    throw new Error("Not used by Coding Agent tests.");
  }

  deleteCost(): Promise<void> {
    return Promise.resolve();
  }

  translate(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  upsertUnattributed(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  createUnattributed(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  validateStoredKey(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({
      outcome: "unchecked",
      valid: true,
      reason: "provider_not_probeable",
    });
  }

  startCodexDeviceSignIn(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  completeCodexDeviceSignIn(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  getDefaultSnapshotUnattributed(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  findModelLimits(): null {
    return null;
  }

  previewCostRuleMatchingSpans(): Promise<never> {
    throw new Error("Not used by Coding Agent tests.");
  }

  applyCodexCodingDefaults(): Promise<void> {
    return Promise.resolve();
  }

  privateEndpointBindingsForOrganization(): Promise<never> {
    return Promise.reject(new Error("privateEndpointBindingsForOrganization is not used by Coding agent tests."));
  }

  privateEndpointBindingsForProject(): Promise<never> {
    return Promise.reject(new Error("privateEndpointBindingsForProject is not used by Coding agent tests."));
  }

  privateEndpointScopeForProject(): Promise<never> {
    return Promise.reject(new Error("privateEndpointScopeForProject is not used by Coding agent tests."));
  }

  privateEndpointsHeadersForProject(): Promise<never> {
    return Promise.reject(new Error("privateEndpointsHeadersForProject is not used by Coding agent tests."));
  }

  listPrivateEndpointsForOrganization(): Promise<never> {
    return Promise.reject(new Error("listPrivateEndpointsForOrganization is not used by Coding agent tests."));
  }

  listPrivateEndpointsForStaff(): Promise<never> {
    return Promise.reject(new Error("listPrivateEndpointsForStaff is not used by Coding agent tests."));
  }

  bindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("bindPrivateEndpointHostname is not used by Coding agent tests."));
  }

  rebindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("rebindPrivateEndpointHostname is not used by Coding agent tests."));
  }

  unbindPrivateEndpointHostname(): Promise<never> {
    return Promise.reject(new Error("unbindPrivateEndpointHostname is not used by Coding agent tests."));
  }

  registerPrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("registerPrivateEndpoint is not used by Coding agent tests."));
  }

  updatePrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("updatePrivateEndpoint is not used by Coding agent tests."));
  }

  removePrivateEndpoint(): Promise<never> {
    return Promise.reject(new Error("removePrivateEndpoint is not used by Coding agent tests."));
  }
}

/** The log and metric reactions, inert unless a test hands its own. */
export const inertReceivedFacts: CodingAgentProcessingPipelineDeps["receivedFacts"] = {
  contributeReceivedSpan: async () => undefined,
  contributeReceivedLogRecord: async () => undefined,
  contributeReceivedMetricPoint: async () => undefined,
};

/** Builds the real pipeline definition without opening its runtime adapters. */
export function buildTestCodingAgentProcessingPipeline(
  github?: GithubApi,
  receivedFacts: CodingAgentProcessingPipelineDeps["receivedFacts"] = inertReceivedFacts,
  installationBackfill?: CodingAgentProcessingPipelineDeps["installationBackfill"],
) {
  return EventingCodingAgentProcessingAdapter.create({
    traceCanonicalisation: new TestTraceCanonicalisationService(),
    modelProviders: new TestModelProviderService(),
    costMetrics: new NoopCostMetrics(),
    projections: new NoopCodingAgentProjectionPersistence(),
    projects: createTestProjects(),
    clock: new TestClock(),
    defaultRetentionDays: () => 365,
    sessionContextMemo: MemorySessionContextMemoRepository.create(),
    sessionFoldCache: MemoryCodingAgentSessionFoldCacheRepository.create(),
    github,
    installationBackfill,
    receivedFacts,
    erasedTraces: { findErasedTraceIds: async () => [] },
  }).build();
}

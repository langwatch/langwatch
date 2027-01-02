/**
 * The real evaluator module over its memory repository, for a peer's suite that reads evaluator
 * versions and labels through `EvaluatorApi`. Every peer the module reads permits, names nobody
 * and runs no workflow; a call that would reach one beyond that throws by name.
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi, ModelProviderExecution } from "@langwatch/model-provider-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { EvaluatorModule, type EvaluatorGraph } from "../../app/evaluator.app.ts";
import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";

/** The enabled provider row of a project that set its own Azure Content Safety keys. */
const AZURE_SAFETY_PROVIDER: ModelProviderExecution = {
  id: "provider-azure-safety",
  organizationId: "organization-1",
  provider: "azure_safety",
  name: "Azure Safety",
  enabled: true,
  routingHandle: null,
  scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
  customKeys: {
    AZURE_CONTENT_SAFETY_ENDPOINT: "https://acme.cognitiveservices.azure.com",
    AZURE_CONTENT_SAFETY_KEY: "key",
  },
  customModels: [],
  customEmbeddingsModels: [],
  extraHeaders: [],
  rateLimitRpm: null,
  rateLimitTpm: null,
  rateLimitRpd: null,
  fallbackPriorityGlobal: null,
  providerConfig: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  models: null,
  embeddingsModels: null,
  isSystem: false,
  embeddingsUnsupported: false,
};

/** OpenAI on its own address in Europe, listing a model it shut down. */
export const OPENAI_IN_EUROPE: Record<string, ModelProviderExecution> = {
  openai: {
    ...AZURE_SAFETY_PROVIDER,
    id: "provider-openai",
    provider: "openai",
    name: "OpenAI",
    customKeys: { OPENAI_API_KEY: "key", OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
    customModels: [{ id: "gpt-5-mini", label: "gpt-5-mini", type: "chat" }],
  },
};

/** The execution providers of a project, with or without its own Azure Content Safety keys. */
export function executionProviders({
  azureSafety,
}: {
  azureSafety: boolean;
}): Record<string, ModelProviderExecution> {
  return azureSafety ? { azure_safety: AZURE_SAFETY_PROVIDER } : {};
}

function unreachable(what: string): () => never {
  return () => {
    throw new Error(`an evaluator over memory never reaches ${what}`);
  };
}

/** `EvaluatorApi` as the evaluator module answers it; `workflows` adds what a run reaches. */
export function evaluatorOverMemory({
  workflows = {},
  enabledFlags = [],
  piiAccess = { kind: "available" },
  azureSafety = false,
  isOpenAiKeySet = false,
  isSaas = false,
}: {
  workflows?: Partial<WorkflowApi>;
  /** The feature flags on for every project, release_online_evaluations_editor among them. */
  enabledFlags?: readonly string[];
  /** Whether a project may run the PII model, or a read that fails; available unless said. */
  piiAccess?: PiiEvaluationAccess | Error;
  /** Whether every project has its Azure Safety keys. */
  azureSafety?: boolean;
  /** Whether the install has the OpenAI key its moderation checks ran on. */
  isOpenAiKeySet?: boolean;
  /** The hosted product, whose moved language checks ask LangWatch Instant. */
  isSaas?: boolean;
} = {}): EvaluatorApi {
  const graph: EvaluatorGraph = {
    findLinkedWorkflow: unreachable("a linked workflow"),
    archiveLinkedWorkflow: unreachable("a linked workflow"),
    replicateEvaluatorWorkflow: unreachable("a workflow replication"),
    deleteReplicatedWorkflow: unreachable("a workflow replication"),
  };

  return EvaluatorModule.createWithGraph(
    {
      repositories: { evaluators: MemoryEvaluatorRepository.create() },
      dependencies: {
        permissions: createApiFixture<AuthzApi>({
          hasPermission: async () => true,
          can: async () => true,
          getScope: async ({ projectId }) => ({
            type: "project",
            id: projectId ?? "project-1",
            teamId: "team-1",
            organizationId: "organization-1",
          }),
        }),
        auditLog: createApiFixture<AuditLogApi>({ listEntityHistory: async () => [] }),
        users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
        workflows: createApiFixture<WorkflowApi>({
          assertInProject: async () => void 0,
          setWorkflowFlags: async () => void 0,
          ...workflows,
        }),
        modelProviders: createApiFixture<ModelProviderApi>({
          resolveDecisionModel: async () => ({ kind: "langwatch" }),
          listDecisionModelsForProject: async () => [],
          getExecutionProviders: async () => executionProviders({ azureSafety }),
          resolveModelForFeature: async ({ featureKey }) => ({
            model: "openai/gpt-6-luna",
            source: "role_default",
            scope: "project",
            feature: {
              key: featureKey,
              role: "DEFAULT",
              displayName: "New evaluator model",
              description: "",
            },
          }),
          assertEvaluatorModelEnabled: async () => void 0,
        }),
        projects: createApiFixture<ProjectApi>({
          getOrganizationId: async () => "organization-1",
          findOrganizationId: async () => "organization-1",
          listIdsByOrganization: async ({ organizationId }) => [organizationId],
          findLiveNonGovernanceIdsByOrganization: async () => ["project-1"],
        }),
        flags: createApiFixture<FeatureFlagApi>({
          isEnabled: async (flagKey) => enabledFlags.includes(flagKey),
          resolveEnabledState: async (flagKey) => (enabledFlags.includes(flagKey) ? "on" : "off"),
        }),
        plans: createApiFixture<EntitlementApi>({
          getActivePlan: async () => ({
            planSource: "free",
            type: "ENTERPRISE",
            name: "Uncapped",
            free: false,
            maxMembers: 100,
            maxMembersLite: 0,
            maxMembersDeveloper: 0,
            maxMessagesPerMonth: 1_000_000,
            canPublish: true,
            prices: { USD: 0, EUR: 0 },
          }),
        }),
        privacy: createApiFixture<DataPrivacyApi>({
          getPiiEvaluationAccess: async () => {
            if (piiAccess instanceof Error) throw piiAccess;
            return piiAccess;
          },
          getPiiCheckTerms: async () => ({
            terms: { kind: "licensed" },
            monthlyMaximumNanoUsd: null,
            usedNanoUsd: null,
            pausedUntil: null,
          }),
        }),
      },
      channels: {
        guardrails: createApiFixture<GatewayApi>({
          findGuardrailsStoppedBy: async () => [],
          listGuardrails: async () => [],
        }),
        monitors: { list: async () => [], findRunningByEvaluator: async () => [] },
        corrections: { getById: unreachable("a correction") },
      },
      config: { publicBaseUrl: "https://langwatch.test", isSaas },
      resources: new ResourceScope(),
      secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    },
    graph,
    { isOpenAiKeySet },
  );
}

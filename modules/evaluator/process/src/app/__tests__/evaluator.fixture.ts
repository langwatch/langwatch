/**
 * Evaluator application with memory persistence and stub collaborators;
 * repository is real but in-memory.
 */
import type { AnnotationApi } from "@langwatch/annotation-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderResolution, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorRunningEvaluator } from "@langwatch/monitor-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { vi } from "vitest";

import type { EvaluatorChannels } from "../../channels/evaluator.channels.ts";
import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import { EvaluatorModule, type EvaluatorGraph } from "../evaluator.app.ts";

/** The workflow rows, as recording doubles. */
export function testEvaluatorGraph(overrides: Partial<EvaluatorGraph> = {}): EvaluatorGraph {
  return {
    findLinkedWorkflow: vi.fn(async () => ({ id: "workflow-1", name: "Judge" })),
    archiveLinkedWorkflow: vi.fn(async () => ({ id: "workflow-1" })),
    replicateEvaluatorWorkflow: vi.fn(async () => "workflow-2"),
    deleteReplicatedWorkflow: vi.fn(async () => void 0),
    ...overrides,
  };
}

/** One resolved model, in the shape the provider gateway answers with. */
export function testModelResolution(featureKey: string, model: string): ModelProviderResolution {
  return {
    model,
    source: "role_default",
    scope: "project",
    feature: {
      key: featureKey,
      role: featureKey === "analytics.topic_clustering_embeddings" ? "EMBEDDINGS" : "DEFAULT",
      displayName: featureKey,
      description: "",
    },
  };
}

/** Permits every project unless the case says which ones it permits. */
export function testEvaluatorPermissions(permits: (projectId: string) => boolean): AuthzApi {
  return createApiFixture<AuthzApi>({
    hasPermission: vi.fn(async (check: { projectId?: string }) => permits(check.projectId ?? "")),
  });
}

/** A plan in the resolved shape; no creation cap unless the case sets one. */
export function testPlan(overrides: Partial<Plan> = {}): Plan {
  return {
    planSource: "free",
    type: "FREE",
    name: "Free",
    free: true,
    maxMembers: 2,
    maxMembersLite: 0,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 50_000,
    canPublish: true,
    prices: { USD: 0, EUR: 0 },
    ...overrides,
  };
}

export function createEvaluatorTestApp(
  input: Readonly<{
    repository?: MemoryEvaluatorRepository;
    modelProviders?: Partial<ModelProviderApi>;
    permissions?: AuthzApi;
    graph?: EvaluatorGraph;
    /** The organization's plan; uncapped unless the case says otherwise. */
    plan?: Partial<Plan>;
    workflows?: Partial<WorkflowApi>;
    users?: UserApi;
    auditLog?: AuditLogApi;
    /** Whether release_online_evaluations_editor is on; off unless the case says so. */
    editorFlag?: boolean;
    flags?: FeatureFlagApi;
    privacy?: Partial<DataPrivacyApi>;
    /** What the gateway answers about its guardrails; a save stops none unless the case says so. */
    guardrails?: Partial<GatewayApi>;
    /** The online evaluations that are on and run each evaluator; none unless given. */
    running?: readonly MonitorRunningEvaluator[];
    /** The checks that run the project's evaluators; none unless the case names them. */
    channels?: Partial<EvaluatorChannels>;
    /** The corrections a save's examples are made from. */
    corrections?: Partial<AnnotationApi>;
  }> = {},
): Readonly<{
  app: EvaluatorModule;
  repository: MemoryEvaluatorRepository;
  modelProviders: ModelProviderApi;
  permissions: AuthzApi;
  graph: EvaluatorGraph;
}> {
  const graph = input.graph ?? testEvaluatorGraph();
  const permissions = input.permissions ?? testEvaluatorPermissions(() => true);
  const repository = input.repository ?? MemoryEvaluatorRepository.create();
  const modelProviders = createApiFixture<ModelProviderApi>({
    resolveModelForFeature: vi.fn(async ({ featureKey }: { featureKey: string }) =>
      testModelResolution(
        featureKey,
        featureKey === "evaluator.create_default"
          ? "anthropic/claude-sonnet-4-5"
          : "openai/text-embedding-3-large",
      ),
    ),
    checkModelsForSave: async () => [],
    ...input.modelProviders,
  });

  const app = EvaluatorModule.createWithGraph(
    {
      repositories: { evaluators: repository },
      dependencies: {
        permissions,
        auditLog:
          input.auditLog ?? createApiFixture<AuditLogApi>({ listEntityHistory: async () => [] }),
        users: input.users ?? createApiFixture<UserApi>({ getProfiles: async () => [] }),
        workflows: createApiFixture<WorkflowApi>({
          assertInProject: async () => void 0,
          setWorkflowFlags: async () => void 0,
          getById: async ({ id }) => ({ id, publishedId: null }) as never,
          ...input.workflows,
        }),
        modelProviders,
        projects: createApiFixture<ProjectApi>({
          getOrganizationId: async () => "organization-1",
          findOrganizationId: async () => "organization-1",
          listIdsByOrganization: async () => ["project-1", "project-2"],
        }),
        flags:
          input.flags ??
          createApiFixture<FeatureFlagApi>({ isEnabled: async () => input.editorFlag ?? false }),
        plans: createApiFixture<EntitlementApi>({
          getActivePlan: async () => testPlan(input.plan),
        }),
        privacy: createApiFixture<DataPrivacyApi>({
          getPiiEvaluationAccess: async () => ({ kind: "available" }),
          getPiiCheckTerms: async () => ({
            terms: { kind: "licensed" },
            monthlyMaximumNanoUsd: null,
            usedNanoUsd: null,
            pausedUntil: null,
          }),
          ...input.privacy,
        }),
      },
      channels: {
        guardrails: createApiFixture<GatewayApi>({
          findGuardrailsStoppedBy: async () => [],
          listGuardrails: async () => [],
          ...input.guardrails,
        }),
        corrections: createApiFixture<AnnotationApi>(input.corrections ?? {}),
        monitors: {
          list: async () => [],
          findRunningByEvaluator: async () => [...(input.running ?? [])],
        },
        ...input.channels,
      },
      config: { publicBaseUrl: "https://langwatch.test", isSaas: false },
      resources: new ResourceScope(),
      secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    },
    graph,
  );

  return { app, repository, modelProviders, permissions, graph };
}

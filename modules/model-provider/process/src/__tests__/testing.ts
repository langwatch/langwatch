import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
/**
 * A real model-provider application over memory rows that executes through a live execution proxy
 * (nlpgo's `/go/proxy/v1`), for suites in other modules that measure real provider calls.
 */
import type { ModelProvider, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";

import {
  createModelProviderTestDataPrivacy,
  createModelProviderTestInfrastructure,
  createModelProviderTestManagedProviders,
  createModelProviderTestOrganizations,
  createModelProviderTestProjects,
  createModelProviderTestSecrets,
} from "../app/__tests__/model-provider.fixture.ts";
import { ModelProviderModule } from "../app/model-provider.app.ts";
import { MemoryModelProviderRepositories } from "../repositories/memory/memory.model-provider.repositories.ts";
import { VercelAiModelTranslationService } from "../services/vercel-ai-model-translation.service.ts";

/** The organization every project of the test project reader belongs to. */
export const TEST_ORGANIZATION_ID = "organization-1";

/** One stored provider row: the provider key and the credentials it carries. */
export type ModelProviderTestRow = {
  provider: string;
  customKeys: Record<string, string>;
  customModels?: string[];
  customEmbeddingsModels?: string[];
};

function rowOf(row: ModelProviderTestRow, index: number): ModelProvider {
  const at = new Date("2026-12-01T00:00:00.000Z");
  const models = (ids: string[] | undefined, type: "chat" | "embedding") =>
    (ids ?? []).map((id) => ({ id, label: id, type }));
  return {
    id: `provider-${index + 1}`,
    organizationId: TEST_ORGANIZATION_ID,
    provider: row.provider,
    name: row.provider,
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "ORGANIZATION", scopeId: TEST_ORGANIZATION_ID }],
    customKeys: row.customKeys,
    customModels: models(row.customModels, "chat"),
    customEmbeddingsModels: models(row.customEmbeddingsModels, "embedding"),
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: at,
    updatedAt: at,
  };
}

/**
 * The application holding `rows`, executing every call through `executionProxyBaseUrl` and
 * sending `nlpInternalSecret`, the secret that proxy requires.
 */
export async function modelProviderOverExecutionProxy({
  executionProxyBaseUrl,
  nlpInternalSecret,
  rows,
}: {
  executionProxyBaseUrl: string;
  nlpInternalSecret: string;
  rows: readonly ModelProviderTestRow[];
}): Promise<ModelProviderApi> {
  const repositories = MemoryModelProviderRepositories.create();
  for (const [index, row] of rows.entries()) {
    await repositories.providers.create(rowOf(row, index), { userId: null, apiKeyId: null });
  }
  const projects = createModelProviderTestProjects();
  return ModelProviderModule.createForTesting({
    repositories,
    executionProxyBaseUrl,
    nlpInternalSecret,
    infrastructure: createModelProviderTestInfrastructure({
      translation: VercelAiModelTranslationService.create({
        projects,
        executionProxyBaseUrl,
        nlpInternalSecret,
      }),
    }),
    dependencies: {
      projects,
      organizations: createModelProviderTestOrganizations(),
      permissions: createApiFixture<AuthzApi>({
        hasProjectPermission: async () => true,
        getStanding: async () => ({ person: true, organization: true }),
        getDecision: async () => ({ permitted: true, organizationRole: null }),
      }),
      dataPrivacy: createModelProviderTestDataPrivacy(),
      managed: createModelProviderTestManagedProviders(),
      secrets: createModelProviderTestSecrets(),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      apiKeys: createApiFixture<ApiKeyApi>({ findById: async () => null }),
      users: createApiFixture<UserApi>({}),
      notifications: createApiFixture<NotificationService>({}),
    },
  });
}

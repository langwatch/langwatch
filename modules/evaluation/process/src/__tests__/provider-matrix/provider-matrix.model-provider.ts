/**
 * The installed model-provider module over memory stores, executing every call through a live
 * nlpgo proxy that requires `nlpInternalSecret`. Peers it does not need are API fixtures.
 */
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { ManagedProviderApi } from "@langwatch/enterprise-managed-provider-contract";
import { EventSourcing } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  ModelProviderApi,
  ModelProviderServerConfig,
} from "@langwatch/model-provider-contract";
import { modelProviderProcessModule } from "@langwatch/model-provider-process";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi, projectWithTeamSchema } from "@langwatch/project-contract";
import { SecretApi } from "@langwatch/secret-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";

/** The organization every project of the matrix belongs to. */
export const MATRIX_ORGANIZATION_ID = "organization-1";

/** One stored provider row: the provider key and the credentials it carries. */
export type MatrixProviderRow = {
  provider: string;
  customKeys: Record<string, string>;
  customModels?: readonly string[];
  customEmbeddingsModels?: readonly string[];
};

/** A deployment with no platform credentials or fallbacks: every call uses the seeded rows. */
function matrixConfig({ nlpServiceUrl }: { nlpServiceUrl: string }): ModelProviderServerConfig {
  return {
    blockLocalHttpCalls: false,
    allowedProxyHosts: [],
    defaultModel: undefined,
    nlpServiceUrl,
    gatewayInternalUrl: undefined,
    gatewayPublicUrl: undefined,
    gatewayLegacyUrl: undefined,
    probeBaseUrls: {
      gemini: undefined,
      deepseek: undefined,
      xai: undefined,
      cerebras: undefined,
      groq: undefined,
      elevenlabs: undefined,
    },
    providerFallbacks: {
      OPENAI_BASE_URL: undefined,
      ANTHROPIC_BASE_URL: undefined,
      AZURE_OPENAI_ENDPOINT: undefined,
      CUSTOM_BASE_URL: undefined,
      VERTEXAI_PROJECT: undefined,
      VERTEXAI_LOCATION: undefined,
      AWS_REGION_NAME: undefined,
    },
    allowAmbientBedrockCredentials: false,
    modelDataResidency: "any",
    codexOAuthIssuer: undefined,
  };
}

function matrixProject(id: string) {
  const at = new Date("2026-01-01T00:00:00.000Z");
  return projectWithTeamSchema.parse({
    id,
    name: "Matrix Project",
    slug: "matrix-project",
    apiKey: "matrix-api-key",
    lwqlKey: "matrix-lwql-key",
    teamId: "team-1",
    language: "typescript",
    framework: "langchain",
    kind: "application",
    firstMessage: false,
    integrated: true,
    createdAt: at,
    updatedAt: at,
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: null,
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
    team: {
      id: "team-1",
      name: "Team",
      slug: "team",
      organizationId: MATRIX_ORGANIZATION_ID,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
  });
}

/** The memory stores plus the eventing the module's spend pipeline reads. */
function matrixStores() {
  const stores = memoryStores();
  const eventing = new EventSourcing({
    enabled: false,
    participation: "produce",
    processManagerMode: "producer-only",
  });
  return {
    tier: stores.tier,
    order: [...stores.order, "eventing"],
    read: (name: string) => (name === "eventing" ? eventing : stores.read(name)),
  };
}

function modelsOf(ids: readonly string[] | undefined, type: "chat" | "embedding") {
  return (ids ?? []).map((id) => ({ id, label: id, type }));
}

/** The module's API over `rows`, its execution proxy at `nlpServiceUrl` + `/go/proxy/v1`. */
export async function modelProviderOverNlpgo({
  nlpServiceUrl,
  nlpInternalSecret,
  rows,
}: {
  nlpServiceUrl: string;
  nlpInternalSecret: string;
  rows: readonly MatrixProviderRow[];
}): Promise<{ models: ModelProviderApi; stop: () => Promise<void> }> {
  const resolver = SecretsResolver.over(
    SecretsChain.start({
      environment: { LANGWATCH_NLP_INTERNAL_SECRET: nlpInternalSecret },
    }).withEnv(),
  );
  const runtime = await bootInstalledProcess({
    role: "worker",
    modules: [modelProviderProcessModule],
    config: { "model-provider": matrixConfig({ nlpServiceUrl }) },
    stores: matrixStores(),
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
    peers: [
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>({}) }),
      testPeer({
        token: ProjectApi,
        instance: createApiFixture<ProjectApi>({
          getWithTeam: async (id: string) => matrixProject(id),
          findWithTeam: async (id: string) => matrixProject(id),
          findOrganizationId: async () => MATRIX_ORGANIZATION_ID,
        }),
      }),
      testPeer({
        token: OrganizationApi,
        instance: createApiFixture<OrganizationApi>({
          getBillingProfile: async ({ organizationId }: { organizationId: string }) => ({
            id: organizationId,
            name: "Matrix Organization",
            billingCustomerId: null,
          }),
        }),
      }),
      testPeer({
        token: AuthzApi,
        instance: createApiFixture<AuthzApi>({
          hasProjectPermission: async () => true,
          getStanding: async () => ({ person: true, organization: true }),
          getDecision: async () => ({ permitted: true, organizationRole: null }),
        }),
      }),
      testPeer({
        token: DataPrivacyApi,
        instance: createApiFixture<DataPrivacyApi>({
          intoGoogleApplicationCredentials: (build) => build(undefined),
        }),
      }),
      testPeer({
        token: ManagedProviderApi,
        instance: createApiFixture<ManagedProviderApi>({
          isManagedProvider: () => false,
          buildLitellmParameters: async ({ params }) => params,
        }),
      }),
      testPeer({
        token: SecretApi,
        instance: createApiFixture<SecretApi>({ getValues: async () => ({}) }),
      }),
      testPeer({
        token: FeatureFlagApi,
        instance: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      }),
      testPeer({
        token: ApiKeyApi,
        instance: createApiFixture<ApiKeyApi>({ findById: async () => null }),
      }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>({}) }),
      testPeer({
        token: NotificationService,
        instance: createApiFixture<NotificationService>({}),
      }),
    ],
  });
  const models = runtime.module(modelProviderProcessModule).provided;
  for (const row of rows) {
    await models.upsert(
      {
        organizationId: MATRIX_ORGANIZATION_ID,
        provider: row.provider,
        enabled: true,
        customKeys: row.customKeys,
        customModels: modelsOf(row.customModels, "chat"),
        customEmbeddingsModels: modelsOf(row.customEmbeddingsModels, "embedding"),
        scopes: [{ scopeType: "ORGANIZATION", scopeId: MATRIX_ORGANIZATION_ID }],
      },
      { id: "user-1" },
    );
  }
  return { models, stop: () => runtime.stop() };
}

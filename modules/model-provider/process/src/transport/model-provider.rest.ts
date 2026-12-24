/**
 * `/api/model-providers`: a project's model providers behind its own key, and
 * under `/organization` the organization's own rows behind any key that holds
 * the permission there. A write reads back rather than echoing what was sent.
 */
import {
  baseResponses,
  conflictResponses,
  defineMiddlewareContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import {
  type ApiResponseModelProvider,
  type ApiResponseOrganizationModelProvider,
  apiResponseModelProvidersSchema,
  apiResponseOrganizationModelProviderSchema,
  apiResponseOrganizationModelProvidersSchema,
  createOrganizationModelProviderInputSchema,
  type CustomModelEntry,
  customModelEntrySchema,
  type Model,
  ModelProviderApi,
  type ModelProviderSummary,
  modelProviderRestParamsSchema,
  updateModelProviderInputSchema,
  updateOrganizationModelProviderInputSchema,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import { toCanonicalCustomModelList } from "../rules/custom-model-list.rules.ts";
import { modelProviderRequesterOf } from "../rules/model-provider-lineage.rules.ts";
import { modelDefaultsRestCredential } from "./model-defaults.rest.ts";

const logger = createLogger("langwatch:api:model-providers");

/** Who an organization-level write came in as: the key and its person, if any. */
export const modelProviderKeyCaller = defineMiddlewareContext(
  "modelProviderKeyCaller",
  z.object({ apiKeyId: z.string().nullable(), userId: z.string().nullable() }),
);

export const modelProviderRest = defineRestRouter(ModelProviderApi)
  .withNamespace("model-providers")
  .withVersion(MANAGEMENT_API_VERSION)

  // Read scope, mirroring the tRPC modelProvider getAllForProject.
  .get("/", "getApiModelProviders")
  .withPermission("project:view", { legacyKey: "legacy_project_key_connected_agents" })
  .withOutput(apiResponseModelProvidersSchema)
  .withDocs({
    tags: ["Model Providers"],
    description: "List all model providers for a project with masked API keys",
    responses: baseResponses,
  })
  .handle(async ({ app, scope }) => {
    logger.info({ projectId: scope.id }, "Getting all model providers for project");

    return published(await app.getForProject({ projectId: scope.id }));
  })

  // Write scope, mirroring the tRPC modelProvider update.
  .put("/:provider", "putApiModelProvidersByProvider")
  .keepsRecords()
  // Every save asks the stored provider's model list, at its saved address too (ADR-220, 223).
  .sendsToUrl({ when: () => true })
  .withParams(modelProviderRestParamsSchema)
  .withInput(updateModelProviderInputSchema)
  .withPermission("project:update")
  .withOutput(apiResponseModelProvidersSchema)
  .withDocs({
    tags: ["Model Providers"],
    description: "Create or update a model provider",
    // 400 comes from `baseResponses` with the framework's envelope.
    responses: { ...baseResponses, ...conflictResponses },
  })
  .withAudit("management.model-provider.update")
  .withMiddlewareContext(modelDefaultsRestCredential)
  .handle(async ({ app, input, scope }, credential) => {
    const { provider, ...data } = input;

    logger.info({ projectId: scope.id, provider }, "Upserting model provider");

    // Uncaught on purpose: the application's refusal carries its own status and
    // code, and the framework boundary renders it; catching to rethrow
    // flattened every case to 400.
    await app.upsertUnattributed({
      projectId: scope.id,
      provider,
      enabled: data.enabled,
      customKeys: data.customKeys,
      customModels: toCanonicalCustomModelList(data.customModels, "chat"),
      customEmbeddingsModels: toCanonicalCustomModelList(data.customEmbeddingsModels, "embedding"),
      clearedSecrets: data.clearedSecrets,
      extraHeaders: data.extraHeaders,
      defaultModel: deriveQualifiedDefaultModel({ provider, model: data.defaultModel }),
      requestedBy: modelProviderRequesterOf({ credential }),
    });

    const providers = await app.getForProject({ projectId: scope.id });

    logger.info({ projectId: scope.id, provider }, "Successfully upserted model provider");

    return published(providers);
  })

  .get("/organization", "getApiModelProvidersOrganization")
  .withCredential("api_key")
  .withPermission("organization:view", { at: "organization" })
  .withOutput(apiResponseOrganizationModelProvidersSchema)
  .withDocs({
    tags: ["Model Providers"],
    description:
      "List the organization's own model providers with masked API keys. Requires organization:view at the organization.",
    responses: baseResponses,
  })
  .handle(async ({ app, scope }) => {
    const organizationId = scope.id;
    const providers = await app.listForOrganization({ organizationId });

    return {
      providers: providers
        .filter((provider) => isOrganizationRow({ provider, organizationId }))
        .map(publishedOrganizationProvider),
    };
  })

  .put("/organization/:provider", "putApiModelProvidersOrganizationByProvider")
  .keepsRecords()
  // Every save asks the provider's model list at its saved address (ADR-223), as the project PUT.
  .sendsToUrl({ when: () => true })
  .withCredential("api_key")
  .withParams(modelProviderRestParamsSchema)
  .withInput(updateOrganizationModelProviderInputSchema)
  .withPermission("organization:manage", { at: "organization" })
  .withOutput(apiResponseOrganizationModelProviderSchema)
  .withDocs({
    tags: ["Model Providers"],
    description:
      "Create or update an organization-level model provider. Secret fields left out, or sent masked, keep their stored value. Requires organization:manage at the organization.",
    responses: { ...baseResponses, ...conflictResponses },
  })
  .withAudit("management.model-provider.update")
  .withMiddlewareContext(modelProviderKeyCaller)
  .handle(async ({ app, input, scope }, caller) => {
    const { provider, id, ...data } = input;
    const organizationId = scope.id;

    logger.info({ organizationId, provider }, "Upserting organization model provider");

    const saved = await app.upsertUnattributed({
      ...(id ? { id } : {}),
      organizationId,
      provider,
      enabled: data.enabled,
      customKeys: data.customKeys,
      customModels: toCanonicalCustomModelList(data.customModels, "chat"),
      customEmbeddingsModels: toCanonicalCustomModelList(data.customEmbeddingsModels, "embedding"),
      clearedSecrets: data.clearedSecrets,
      extraHeaders: data.extraHeaders,
      defaultModel: deriveQualifiedDefaultModel({ provider, model: data.defaultModel }),
      requestedBy: caller,
    });

    return publishedOrganizationProvider({ ...saved, isSystem: false });
  })

  .post("/organization/:provider", "postApiModelProvidersOrganizationByProvider")
  .keepsRecords()
  .sendsToUrl({ when: () => true })
  .withCredential("api_key")
  .withParams(modelProviderRestParamsSchema)
  .withInput(createOrganizationModelProviderInputSchema)
  .withPermission("organization:manage", { at: "organization" })
  .withStatus(201)
  .withOutput(apiResponseOrganizationModelProviderSchema)
  .withDocs({
    tags: ["Model Providers"],
    description:
      "Add a model provider to the organization, next to any it already holds of the same provider. Never changes an existing one. Applies to the whole organization unless `scopes` names teams or projects in it. Requires organization:manage at the organization, and write access at every scope named.",
    responses: baseResponses,
  })
  .withAudit("management.model-provider.create")
  .withMiddlewareContext(modelProviderKeyCaller)
  .handle(async ({ app, input, scope }, caller) => {
    const { provider, name, scopes, ...data } = input;
    const organizationId = scope.id;

    logger.info({ organizationId, provider }, "Creating organization model provider");

    const saved = await app.createUnattributed({
      organizationId,
      provider,
      name,
      scopes,
      enabled: data.enabled,
      customKeys: data.customKeys,
      customModels: toCanonicalCustomModelList(data.customModels, "chat"),
      customEmbeddingsModels: toCanonicalCustomModelList(data.customEmbeddingsModels, "embedding"),
      clearedSecrets: data.clearedSecrets,
      extraHeaders: data.extraHeaders,
      defaultModel: deriveQualifiedDefaultModel({ provider, model: data.defaultModel }),
      requestedBy: caller,
    });

    return publishedOrganizationProvider({ ...saved, isSystem: false });
  })
  .build();

function isOrganizationRow({
  provider,
  organizationId,
}: {
  provider: ModelProviderSummary;
  organizationId: string;
}): boolean {
  return (
    !provider.isSystem &&
    provider.scopes.some(
      (scope) => scope.scopeType === "ORGANIZATION" && scope.scopeId === organizationId,
    )
  );
}

function publishedOrganizationProvider(
  provider: PublishableProvider,
): ApiResponseOrganizationModelProvider {
  return {
    ...publishedProvider(provider),
    id: provider.id,
    name: provider.name,
    updatedAt: provider.updatedAt.toISOString(),
  };
}

/**
 * litellm routes on `provider/model`, so a bare model id is qualified with the
 * provider the path named before it is stored.
 */
function deriveQualifiedDefaultModel({
  provider,
  model,
}: {
  provider: string;
  model: string | undefined;
}): string | undefined {
  if (!model || model.includes("/")) return model;

  return `${provider}/${model}`;
}

/** Main's `apiResponseModelProvidersSchema.parse` over the project's provider map. */
function published(
  providers: Record<string, ModelProviderSummary>,
): Record<string, ApiResponseModelProvider> {
  return Object.fromEntries(
    Object.entries(providers).map(([key, provider]) => [key, publishedProvider(provider)]),
  );
}

/**
 * A registry default carries no id or custom models; a stored row's empty custom list reads null.
 */
/** What the REST answer reads from a provider; a saved row carries no embeddings verdict. */
type PublishableProvider = Omit<ModelProviderSummary, "embeddingsUnsupported">;

function publishedProvider(provider: PublishableProvider): ApiResponseModelProvider {
  const shared = {
    provider: provider.provider,
    enabled: provider.enabled,
    customKeys: provider.customKeys,
    deploymentMapping: provider.deploymentMapping ?? null,
    models: provider.models ?? null,
    embeddingsModels: provider.embeddingsModels ?? null,
    // Always present: a caller that has to presence-check every field cannot read the entry.
    disabledByDefault: provider.disabledByDefault ?? false,
    extraHeaders: provider.extraHeaders ?? [],
  };
  if (provider.isSystem) return shared;

  return {
    id: provider.id,
    ...shared,
    customModels:
      provider.customModels.length > 0 ? toCustomModelEntries(provider.customModels, "chat") : null,
    customEmbeddingsModels:
      provider.customEmbeddingsModels.length > 0
        ? toCustomModelEntries(provider.customEmbeddingsModels, "embedding")
        : null,
    updatedAt: provider.updatedAt.toISOString(),
  };
}

function toCustomModelEntries(models: Model[], mode: CustomModelEntry["mode"]): CustomModelEntry[] {
  return models.map((model) =>
    customModelEntrySchema.parse({
      modelId: model.id,
      displayName: model.label,
      mode,
      maxTokens: model.maxTokens,
      supportedParameters: model.supportedParameters,
      multimodalInputs: model.multimodalInputs,
    }),
  );
}

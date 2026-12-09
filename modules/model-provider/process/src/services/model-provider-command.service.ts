import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  ModelProviderAnchorRequiredError,
  ModelProviderDeprecatedError,
  ModelProviderInvalidError,
  ModelProviderNotFoundError,
  ModelProviderRoutingHandleInvalidError,
  ModelProviderRoutingHandleTakenError,
  ModelProviderScopesRequiredError,
  ModelProviderSkipPermissionsPatternInvalidError,
  detectInvalidSkipPattern,
  modelProviderApiKeyValidationInputSchema,
  modelProviderDeleteInputSchema,
  modelProviderSchema,
  modelProviderTestConnectionInputSchema,
  modelProviderWriteInputSchema,
  type ModelDefaultScope,
  type ModelProvider,
  type ModelProviderSave,
  type ModelProviderApiKeyValidation,
  type ModelProviderApiKeyValidationInput,
  type ModelProviderCredentialVerdict,
  type ModelProviderDeleteInput,
  type ModelProviderTestConnectionInput,
  type ModelProviderWriteInput,
} from "@langwatch/model-provider-contract";
import { nowInstant, toDate } from "@langwatch/time";

import type { ModelProviderConnectionPingService } from "../features/credential-probe/services/model-provider-connection-ping.service.ts";
import type { ModelProviderConnectionRateLimiter } from "../features/credential-probe/services/windowed-model-provider-connection-rate-limiter.service.ts";
import type { ModelProviderOnboardingDefaultsService } from "../features/defaults/services/model-provider-onboarding-defaults.service.ts";
import type { PrivateModelEndpointService } from "../features/private-endpoint/services/private-model-endpoint.service.ts";
import type { ModelProviderModelImportService } from "../features/served-models/services/model-provider-model-import.service.ts";
import type { ModelDefaultRepository } from "../repositories/model-default.repository.ts";
import type {
  ModelProviderLineage,
  ModelProviderRepository,
} from "../repositories/model-provider.repository.ts";
import {
  deriveSkipPermissionsForWrite,
  humanize,
  modelsForWrite,
  rateLimitsForWrite,
} from "../rules/model-provider-write.rules.ts";
import { ModelProviderCredentialWriteService } from "./model-provider-credential-write.service.ts";
import { ModelProviderKeyTargetService } from "./model-provider-key-target.service.ts";
import type { ModelProviderCredentialPolicy } from "./model-provider-keys.service.ts";
import { ModelProviderLineageService } from "./model-provider-lineage.service.ts";
import type { ModelProviderScopeService } from "./model-provider-scope.service.ts";
import type { ModelProviderWriteAuthorizationService } from "./model-provider-write-authorization.service.ts";
import type { ModelProviderIdService } from "./prefixed-model-provider-id.service.ts";
import type { ModelProviderCatalog } from "./registry-model-provider-catalog.service.ts";

type ModelProviderCommandOptions = {
  repository: ModelProviderRepository;
  defaults: ModelDefaultRepository;
  credentialPolicy: ModelProviderCredentialPolicy;
  catalog: ModelProviderCatalog;
  connectionRateLimiter: ModelProviderConnectionRateLimiter;
  connectionPing: ModelProviderConnectionPingService;
  writeAuthorization: ModelProviderWriteAuthorizationService;
  onboardingDefaults: ModelProviderOnboardingDefaultsService;
  ids: ModelProviderIdService;
  scopes: ModelProviderScopeService;
  /** Imports an OpenAI-compatible provider's listed models on save; absent imports nothing. */
  modelImport?: ModelProviderModelImportService;
  /** The standing a create is refused on (ADR-210). */
  standing: Pick<AuthzApi, "getStanding">;
  /** The requesting key a new row's person is read from (ADR-210). */
  apiKeys: Pick<ApiKeyApi, "findById">;
  /** The bound hostnames a save check and Test Connection carry (ADR-203). */
  privateEndpoints: PrivateModelEndpointService;
};

export class ModelProviderCommandService {
  private readonly credentials: ModelProviderCredentialWriteService;
  private readonly lineages: ModelProviderLineageService;
  private readonly keyTargets: ModelProviderKeyTargetService;

  private constructor(private readonly options: ModelProviderCommandOptions) {
    this.credentials = ModelProviderCredentialWriteService.create(options);
    this.lineages = ModelProviderLineageService.create(options);
    this.keyTargets = ModelProviderKeyTargetService.create(options);
  }

  static create(options: ModelProviderCommandOptions): ModelProviderCommandService {
    return new ModelProviderCommandService(options);
  }

  async upsert(input: ModelProviderWriteInput): Promise<ModelProviderSave> {
    this.assertTenantAnchor(input);

    const parsed = modelProviderWriteInputSchema.parse(input);
    this.assertKnownProvider(parsed.provider);
    const routingHandle = this.normalizeRoutingHandle(parsed.routingHandle);
    this.assertValidSkipPermissionsPatterns(parsed.langySkipPermissionsModels);
    const existing = await this.getExistingProvider(parsed);
    const scopes = this.scopesForWrite(parsed, existing);
    await this.authorizeWrite(parsed.actorId, existing?.scopes, scopes);
    const organizationId = await this.resolveOrganizationId(parsed, existing, scopes);
    const lineage = existing
      ? null
      : await this.lineages.lineageForCreate({ input: parsed, organizationId });
    const provider = await this.providerValue({
      parsed,
      existing,
      scopes,
      organizationId,
      routingHandle,
    });
    this.credentials.assertCanBeSwitchedOn({ provider, existing });
    // Before the write and outside any transaction: this asks the provider over the network.
    const imported = await this.importModels({ provider, existing, organizationId });
    const saved = await this.saveProvider(imported?.provider ?? provider, lineage, routingHandle);

    await this.seedOnboardingDefaults(existing, saved);
    await this.saveProjectDefault(parsed);

    const masked = this.withMaskedCredentials(saved);
    return imported?.outcome ? { ...masked, modelImport: imported.outcome } : masked;
  }

  /** A write answers what a read answers: the caller already holds what it sent. */
  private withMaskedCredentials(provider: ModelProvider): ModelProvider {
    return {
      ...provider,
      customKeys: this.options.credentialPolicy.toMaskedKeys(provider.customKeys),
      extraHeaders: this.options.credentialPolicy.maskHeaders(provider.extraHeaders),
    };
  }

  /** A key's write that names a provider by string, landed on the row its scope already holds. */
  async upsertByProviderKey(input: ModelProviderWriteInput): Promise<ModelProviderSave> {
    return this.upsert(await this.keyTargets.resolve(input));
  }

  async delete(input: ModelProviderDeleteInput): Promise<void> {
    this.assertTenantAnchor(input);

    const parsed = modelProviderDeleteInputSchema.parse(input);
    const organizationId = await this.options.scopes
      .getAnchorOrganizationId({
        projectId: parsed.projectId,
        organizationId: parsed.organizationId,
      })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "project_not_found")
          throw new ModelProviderNotFoundError();
        throw error;
      });
    const existingByProvider = async () => {
      if (!parsed.projectId) throw new ModelProviderNotFoundError();
      const projectScopes = await this.options.scopes
        .getProjectScopes(parsed.projectId)
        .catch((error: unknown) => {
          if (HandledError.isHandled(error) && error.code === "project_not_found")
            throw new ModelProviderNotFoundError();
          throw error;
        });
      return this.options.repository.getByProviderForProject({
        provider: parsed.provider,
        projectScopes,
      });
    };
    const existing = parsed.id
      ? await this.options.repository.getById({ id: parsed.id, organizationId })
      : await existingByProvider();

    if (parsed.actorId) {
      await this.options.writeAuthorization.assertCanWrite(parsed.actorId, existing.scopes);
    }

    await this.options.repository.delete({
      id: existing.id,
      organizationId: existing.organizationId,
      projectId: parsed.projectId,
    });
  }

  async validateApiKey(
    input: ModelProviderApiKeyValidationInput,
  ): Promise<ModelProviderApiKeyValidation> {
    const parsed = modelProviderApiKeyValidationInputSchema.parse(input);
    this.assertKnownProvider(parsed.provider);

    return this.options.catalog.validateApiKey(parsed.provider, parsed.customKeys);
  }

  async testConnection(
    input: ModelProviderTestConnectionInput,
  ): Promise<ModelProviderCredentialVerdict> {
    const parsed = modelProviderTestConnectionInputSchema.parse(input);
    const organizationId = await this.options.scopes
      .getAnchorOrganizationId({
        projectId: parsed.projectId,
        organizationId: parsed.organizationId,
      })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "project_not_found")
          throw new ModelProviderNotFoundError();
        throw error;
      });

    const provider = await this.options.repository.getById({
      id: parsed.modelProviderId,
      organizationId,
    });
    if (provider.scopes.length === 0) {
      throw new ModelProviderNotFoundError();
    }

    if (parsed.actorId) {
      await this.options.writeAuthorization.assertCanWrite(parsed.actorId, provider.scopes);
    }

    await this.options.connectionRateLimiter.assertAvailable({ organizationId });

    const privateEndpoints = await this.options.privateEndpoints.bindingsForOrganization({
      organizationId,
    });
    const credential = await this.options.catalog.testConnection(
      provider.provider,
      provider.customKeys ?? {},
      privateEndpoints,
    );
    return this.options.connectionPing.verify({
      row: provider,
      projectId: parsed.projectId,
      credential,
      privateEndpoints,
    });
  }

  private assertTenantAnchor(input: { projectId?: string; organizationId?: string }): void {
    if (!input.projectId && !input.organizationId) {
      throw new ModelProviderAnchorRequiredError("project_or_organization");
    }
  }

  private assertKnownProvider(provider: string): void {
    if (!this.options.catalog.exists(provider)) {
      throw new ModelProviderInvalidError(`Unknown provider: ${provider}`);
    }
  }

  private normalizeRoutingHandle(handle: string | null | undefined): string | null | undefined {
    if (handle === undefined) {
      return undefined;
    }

    const normalized = this.options.catalog.normalizeRoutingHandle(handle);
    const problem = this.options.catalog.classifyRoutingHandleProblem(normalized);
    if (problem) {
      throw new ModelProviderRoutingHandleInvalidError({
        handle: normalized ?? "",
        problem,
      });
    }

    return normalized;
  }

  /**
   * Checked before any database work: a line that never compiles matches
   * nothing, so storing it would leave the operator believing a model is
   * trusted when the gate always says no.
   */
  private assertValidSkipPermissionsPatterns(patterns: readonly string[] | null | undefined): void {
    if (!patterns) {
      return;
    }

    const invalid = detectInvalidSkipPattern(patterns);
    if (invalid) {
      throw new ModelProviderSkipPermissionsPatternInvalidError(invalid);
    }
  }

  private async getExistingProvider(input: ModelProviderWriteInput): Promise<ModelProvider | null> {
    const projectScopes = input.projectId
      ? await this.options.scopes.getProjectScopes(input.projectId).catch((error: unknown) => {
          if (HandledError.isHandled(error) && error.code === "project_not_found") return undefined;
          throw error;
        })
      : undefined;
    const existing = input.id
      ? await this.options.repository.getById({
          id: input.id,
          organizationId: input.organizationId,
          ...(projectScopes ? { projectScopes } : {}),
        })
      : null;
    // A row id names that row only for its own provider; never rewrite one provider into another.
    if (existing && existing.provider !== input.provider) throw new ModelProviderNotFoundError();

    if (!existing) {
      const deprecation = this.options.catalog.pickProviderDeprecation(input.provider);
      if (deprecation) {
        throw new ModelProviderDeprecatedError({
          provider: input.provider,
          replacement: deprecation.replacement,
        });
      }
    }

    return existing;
  }

  private scopesForWrite(
    input: ModelProviderWriteInput,
    existing: ModelProvider | null,
  ): ModelDefaultScope[] {
    if (input.scopes) {
      return input.scopes;
    }

    if (input.projectId) {
      return [{ scopeType: "PROJECT", scopeId: input.projectId }];
    }

    if (existing) {
      return existing.scopes;
    }

    throw new ModelProviderScopesRequiredError();
  }

  private async authorizeWrite(
    actorId: string | undefined,
    oldScopes: ModelDefaultScope[] | undefined,
    scopes: ModelDefaultScope[],
  ): Promise<void> {
    if (!actorId) {
      return;
    }

    await this.options.writeAuthorization.assertCanWrite(actorId, [
      ...(oldScopes ?? []),
      ...scopes,
    ]);
  }

  private async resolveOrganizationId(
    input: ModelProviderWriteInput,
    existing: ModelProvider | null,
    scopes: ModelDefaultScope[],
  ): Promise<string> {
    const organizationId =
      existing?.organizationId ??
      (await this.options.scopes
        .getAnchorOrganizationId({
          projectId: input.projectId,
          organizationId: input.organizationId,
        })
        .catch((error: unknown) => {
          if (HandledError.isHandled(error) && error.code === "project_not_found") {
            throw new ModelProviderInvalidError(
              "Provider scope does not resolve to an organization",
            );
          }
          throw error;
        }));

    const scopeOrganizationId = await this.options.scopes.getOrganizationIdForScopes(scopes);
    if (organizationId !== scopeOrganizationId) {
      throw new ModelProviderInvalidError("Provider scopes must belong to one organization");
    }

    return organizationId;
  }

  private async providerValue(input: {
    parsed: ModelProviderWriteInput;
    existing: ModelProvider | null;
    scopes: ModelDefaultScope[];
    organizationId: string;
    routingHandle: string | null | undefined;
  }): Promise<ModelProvider> {
    const { parsed, existing, scopes, organizationId, routingHandle } = input;
    const customKeys = await this.credentialsForWrite({ input: parsed, existing, organizationId });
    const extraHeaders = this.credentials.headersForWrite({ input: parsed, existing });
    const models = modelsForWrite(parsed, existing);
    const rateLimits = rateLimitsForWrite(parsed, existing);
    const now = toDate(nowInstant());

    return modelProviderSchema.parse({
      id: existing?.id ?? parsed.id ?? this.options.ids.generate({ type: "provider" }),
      organizationId,
      provider: parsed.provider,
      name: parsed.name ?? existing?.name ?? humanize(parsed.provider),
      enabled: parsed.enabled,
      defaultModel: parsed.defaultModel,
      routingHandle:
        routingHandle === undefined ? (existing?.routingHandle ?? null) : routingHandle,
      scopes,
      customKeys,
      ...models,
      extraHeaders,
      ...rateLimits,
      providerConfig:
        parsed.providerConfig === undefined
          ? (existing?.providerConfig ?? null)
          : parsed.providerConfig,
      langySkipPermissionsModels: deriveSkipPermissionsForWrite(parsed, existing),
      lastListedModelIds: existing?.lastListedModelIds ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }

  private async credentialsForWrite({
    input,
    existing,
    organizationId,
  }: {
    input: ModelProviderWriteInput;
    existing: ModelProvider | null;
    organizationId: string;
  }): Promise<Record<string, unknown> | null> {
    if (input.customKeys === undefined) {
      return existing?.customKeys ?? null;
    }

    const normalized = this.options.credentialPolicy.normalizeKeys(
      input.provider,
      input.customKeys,
    );
    const storedCredentialsAreUnreadable =
      existing &&
      existing.customKeys === null &&
      (await this.options.repository.hasStoredCredentials(existing.id));
    this.options.credentialPolicy.assertCredentialsCanBeSaved({
      provider: input.provider,
      incoming: normalized,
      stored: existing?.customKeys ?? null,
      storedCredentialsUnreadable: Boolean(storedCredentialsAreUnreadable),
    });

    const merged = this.options.credentialPolicy.merge({
      incoming: normalized,
      stored: existing?.customKeys ?? null,
    });
    const privateEndpoints = await this.options.privateEndpoints.bindingsForOrganization({
      organizationId,
    });
    await this.options.catalog.assertEndpointAllowed(input.provider, merged, privateEndpoints);
    return merged;
  }

  /** The models the provider lists, asked over the organization's bindings; none without import. */
  private async importModels(input: {
    provider: ModelProvider;
    existing: ModelProvider | null;
    organizationId: string;
  }) {
    const modelImport = this.options.modelImport;
    if (!modelImport) return undefined;
    const privateEndpoints = await this.options.privateEndpoints.bindingsForOrganization({
      organizationId: input.organizationId,
    });
    return modelImport.importIntoSave({ ...input, privateEndpoints });
  }

  /** No lineage means the row exists: an update never writes lineage again. */
  private async saveProvider(
    provider: ModelProvider,
    lineage: ModelProviderLineage | null,
    routingHandle: string | null | undefined,
  ): Promise<ModelProvider> {
    try {
      return lineage
        ? await this.options.repository.create(provider, lineage)
        : await this.options.repository.update(provider);
    } catch (error) {
      if (routingHandle !== undefined && this.options.repository.isRoutingHandleConflict(error)) {
        throw new ModelProviderRoutingHandleTakenError({ handle: routingHandle ?? "" });
      }

      throw error;
    }
  }

  /** A row created disabled, or turned off and back on, is seeded on the enable flip. */
  private async seedOnboardingDefaults(
    existing: ModelProvider | null,
    saved: ModelProvider,
  ): Promise<void> {
    if (!existing || (saved.enabled && !existing.enabled)) {
      await this.options.onboardingDefaults.seed({
        provider: saved.provider,
        scopes: saved.scopes,
      });
    }
  }

  private async saveProjectDefault(input: ModelProviderWriteInput): Promise<void> {
    if (input.defaultModel !== undefined && input.projectId) {
      const organizationId = await this.options.scopes.getOrganizationIdForScope({
        scopeType: "PROJECT",
        scopeId: input.projectId,
      });
      await this.options.defaults.set({
        id: this.options.ids.generate({ type: "default" }),
        organizationId,
        scope: { scopeType: "PROJECT", scopeId: input.projectId },
        key: "DEFAULT",
        model: input.defaultModel,
        authorId: null,
      });
    }
  }
}

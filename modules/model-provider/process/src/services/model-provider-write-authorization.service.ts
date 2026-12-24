import {
  type AuthzPrincipalRef,
  PersonalProjectModelSettingsOwnerOnlyError,
} from "@langwatch/authz-contract";
import {
  ModelDefaultScopeForbiddenError,
  ModelProviderScopeForbiddenError,
  type ModelDefaultApiKeyPrincipal,
  type ModelDefaultScope,
  type ModelProviderRequester,
} from "@langwatch/model-provider-contract";

import { ModelProviderAuthorizationService } from "./model-provider-authorization.service.ts";

/**
 * Shared write check for the model-provider's provider and default commands.
 */
export class ModelProviderWriteAuthorizationService {
  private constructor(private readonly authorization: ModelProviderAuthorizationService) {}

  static create(
    authorization: ModelProviderAuthorizationService,
  ): ModelProviderWriteAuthorizationService {
    return new ModelProviderWriteAuthorizationService(authorization);
  }

  async assertCanWrite(actorId: string, scopes: ModelDefaultScope[]): Promise<void> {
    await this.assertScopes(scopes, "provider", (scope) =>
      this.authorization.canWrite(actorId, scope),
    );
    await this.assertPassesOwnerOnlyRule({ type: "user", id: actorId }, scopes);
  }

  /** Asks the requesting key at every scope a create names, or its person when there is no key. */
  async assertRequesterCanWrite({
    requestedBy: { apiKeyId, userId },
    organizationId,
    scopes,
  }: {
    requestedBy: ModelProviderRequester;
    organizationId: string;
    scopes: ModelDefaultScope[];
  }): Promise<void> {
    await this.assertScopes(scopes, "provider", async (scope) => {
      if (apiKeyId) {
        return this.authorization.apiKeyCanWrite({ apiKeyId, userId, organizationId }, scope);
      }
      return userId ? this.authorization.canWrite(userId, scope) : false;
    });
  }

  async assertCanWriteDefault(actorId: string, scopes: ModelDefaultScope[]): Promise<void> {
    await this.assertScopes(scopes, "default", (scope) =>
      this.authorization.canWrite(actorId, scope),
    );
    await this.assertPassesOwnerOnlyRule({ type: "user", id: actorId }, scopes);
  }

  /**
   * The same scope-by-scope check against the CREDENTIAL a request arrived
   * on, not its owner. One mapping, one refusal, two principals: authorizing
   * only the owner would let a deliberately narrow key write with their grants.
   */
  async assertApiKeyCanWriteDefault(
    apiKey: ModelDefaultApiKeyPrincipal,
    scopes: ModelDefaultScope[],
  ): Promise<void> {
    await this.assertScopes(scopes, "default", (scope) =>
      this.authorization.apiKeyCanWrite(apiKey, scope),
    );
    await this.assertPassesOwnerOnlyRule({ type: "apiKey", id: apiKey.apiKeyId }, scopes);
  }

  /**
   * Where a personal project's prompts go is its owner's to choose (ADR-272). Asked by itself where
   * the door already checked the permission. A null asker is a project's old key: never the owner.
   */
  async assertPassesOwnerOnlyRule(
    asker: AuthzPrincipalRef | null,
    scopes: readonly ModelDefaultScope[],
  ): Promise<void> {
    for (const scope of uniqueScopesOf(scopes)) {
      if (!(await this.authorization.passesOwnerOnlyRule(asker, scope))) {
        throw new PersonalProjectModelSettingsOwnerOnlyError();
      }
    }
  }

  private async assertScopes(
    scopes: ModelDefaultScope[],
    target: "provider" | "default",
    permits: (scope: ModelDefaultScope) => Promise<boolean>,
  ): Promise<void> {
    for (const scope of uniqueScopesOf(scopes)) {
      if (await permits(scope)) {
        continue;
      }

      // The permission named in the refusal is the one that was checked,
      // because both come from the same mapping.
      const input = {
        scopeType: scope.scopeType,
        requiredPermission: ModelProviderAuthorizationService.writePermission(scope.scopeType),
      };
      if (target === "default") {
        throw new ModelDefaultScopeForbiddenError(input);
      }

      throw new ModelProviderScopeForbiddenError(input);
    }
  }
}

function uniqueScopesOf(scopes: readonly ModelDefaultScope[]): Iterable<ModelDefaultScope> {
  return new Map(scopes.map((scope) => [`${scope.scopeType}:${scope.scopeId}`, scope])).values();
}

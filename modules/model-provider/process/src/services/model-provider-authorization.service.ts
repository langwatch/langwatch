import type { AuthzApi, AuthzPrincipalRef } from "@langwatch/authz-contract";
import type {
  ModelDefaultScope,
  ModelDefaultApiKeyPrincipal,
} from "@langwatch/model-provider-contract";

import { modelDefaultWritePermission } from "../rules/model-default-write-permission.rules.ts";

/** Every permission a model-provider scope check can name, read or write. */
type ModelProviderPermission =
  | ReturnType<typeof ModelProviderAuthorizationService.writePermission>
  | "organization:view"
  | "team:view"
  | "project:view";

/**
 * Whether an actor may read or write a model-provider scope.
 */
export class ModelProviderAuthorizationService {
  private constructor(private readonly authz: AuthzApi) {}

  static create(authz: AuthzApi): ModelProviderAuthorizationService {
    return new ModelProviderAuthorizationService(authz);
  }

  async canRead(actorId: string, scope: ModelDefaultScope): Promise<boolean> {
    return this.permits(
      actorId,
      scope,
      ModelProviderAuthorizationService.readPermission(scope.scopeType),
    );
  }

  async canWrite(actorId: string, scope: ModelDefaultScope): Promise<boolean> {
    return this.permits(
      actorId,
      scope,
      ModelProviderAuthorizationService.writePermission(scope.scopeType),
    );
  }

  /**
   * The same question asked of the CREDENTIAL rather than the person who
   * minted it: an API key's own restrictions intersected with what its
   * owner may still do — narrowed to one project answers `false` even for an admin owner.
   */
  async apiKeyCanWrite(
    apiKey: ModelDefaultApiKeyPrincipal,
    scope: ModelDefaultScope,
  ): Promise<boolean> {
    const permission = ModelProviderAuthorizationService.writePermission(scope.scopeType);
    if (scope.scopeType === "PROJECT") {
      // A project scope needs its team to be checked, which only the engine
      // can resolve from the id the caller sent.
      const decision = await this.authz.getApiKeyProjectDecision({
        apiKeyId: apiKey.apiKeyId,
        userId: apiKey.userId,
        organizationId: apiKey.organizationId,
        projectId: scope.scopeId,
        permission,
      });
      return decision.outcome === "allowed";
    }

    return this.authz.hasApiKeyPermission({
      apiKeyId: apiKey.apiKeyId,
      userId: apiKey.userId,
      organizationId: apiKey.organizationId,
      scope: { type: scope.scopeType === "ORGANIZATION" ? "org" : "team", id: scope.scopeId },
      permission,
    });
  }

  /**
   * Whether the personal-project rule (ADR-272) leaves this scope's model settings to the asker:
   * while overseer access is off, a personal project's and its team's are its owner's alone.
   */
  async passesOwnerOnlyRule(
    asker: AuthzPrincipalRef | null,
    { scopeType, scopeId }: ModelDefaultScope,
  ): Promise<boolean> {
    if (scopeType === "ORGANIZATION") return true;

    return this.authz.passesOwnerOnlyRule({
      asker,
      scope: { type: scopeType === "TEAM" ? "team" : "project", id: scopeId },
    });
  }

  /**
   * What writing this scope requires.
   */
  static writePermission(
    scopeType: ModelDefaultScope["scopeType"],
  ): "organization:manage" | "team:manage" | "project:update" {
    return modelDefaultWritePermission(scopeType);
  }

  private static readPermission(
    scopeType: ModelDefaultScope["scopeType"],
  ): "organization:view" | "team:view" | "project:view" {
    if (scopeType === "ORGANIZATION") {
      return "organization:view";
    }

    if (scopeType === "TEAM") {
      return "team:view";
    }

    return "project:view";
  }

  private async permits(
    actorId: string,
    scope: ModelDefaultScope,
    permission: ModelProviderPermission,
  ): Promise<boolean> {
    const tier = scope.scopeType.toLowerCase() as "organization" | "team" | "project";
    const decision = await this.authz.getDecision({
      userId: actorId,
      permission,
      scope: { tier, id: scope.scopeId },
    });

    return decision.permitted;
  }
}

/**
 * A LangWatch API key (`sk-lw-`) resolved to its project's managed model key, which may call only
 * the LangWatch models, and the list that key is served. Specs:
 * specs/ai-gateway/langwatch-models-api-key-door.feature, langwatch-models-list.feature.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayVirtualKeyRecord, LangwatchModelList } from "@langwatch/gateway-contract";
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";

import {
  langwatchModelListWire,
  langwatchModelsKeyIdFor,
} from "../rules/gateway-config-wire.rules.ts";

/** The project's managed model key: an upsert on the project's own id, so never a second. */
export type LangwatchModelsManagedKeys = Readonly<{
  /** `id` is the project's own, `lwm_<projectId>`. */
  ensureForProjectInternal(input: {
    id: string;
    organizationId: string;
    projectId: string;
  }): Promise<GatewayVirtualKeyRecord>;
}>;

export const LANGWATCH_MODELS_RELEASE_FLAG = "release_langwatch_models_api";

/** Why a presented LangWatch API key is refused, as the wire names it. */
export type LangwatchModelsKeyRefusalCode =
  | "permission_denied"
  | "invalid_api_key"
  | "project_required"
  | "langwatch_models_not_enabled";

/** The managed model key a presented key runs under, or the wire code it is refused with. */
type LangwatchModelsKeyResolution =
  | Readonly<{ ok: true; key: GatewayVirtualKeyRecord }>
  | Readonly<{ ok: false; code: LangwatchModelsKeyRefusalCode }>;

type LangwatchModelsKeyCollaborators = Readonly<{
  apiKeys: Pick<ApiKeyApi, "findResolvedToken" | "findVerifiedToken">;
  authz: Pick<AuthzApi, "hasApiKeyPermission">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  managedKeys: LangwatchModelsManagedKeys;
}>;

export class LangwatchModelsKeyService {
  static create(collaborators: LangwatchModelsKeyCollaborators): LangwatchModelsKeyService {
    return new LangwatchModelsKeyService(collaborators);
  }

  private constructor(readonly collaborators: LangwatchModelsKeyCollaborators) {}

  /**
   * An unknown key reads as invalid. A verified key whose organisation lacks LangWatch models, a
   * legacy key, one without models:call or one reaching no single project is refused by name (the
   * key's validity is all that leaks, which the collector already answers); else the project's key.
   */
  async resolve({ token }: { token: string }): Promise<LangwatchModelsKeyResolution> {
    const { apiKeys, authz, managedKeys } = this.collaborators;
    const credential = await apiKeys.findResolvedToken({ token });
    if (!credential) return this.unresolved({ token });
    const { project } = credential;
    if (!(await this.isReleased(project.organizationId))) {
      return { ok: false, code: "langwatch_models_not_enabled" };
    }
    if (credential.type !== "apiKey") return { ok: false, code: "permission_denied" };
    const allowed = await authz.hasApiKeyPermission({
      apiKeyId: credential.apiKeyId,
      userId: credential.userId,
      organizationId: credential.organizationId,
      scope: { type: "project", id: project.id, teamId: project.teamId },
      permission: "models:call",
    });
    if (!allowed) return { ok: false, code: "permission_denied" };
    const key = await managedKeys.ensureForProjectInternal({
      id: langwatchModelsKeyIdFor(project.id),
      organizationId: project.organizationId,
      projectId: project.id,
    });
    return { ok: true, key };
  }

  /**
   * The models a managed model key is served, priced, for a caller the door already asked
   * models:call of: a signed-in person, whose access token the gateway does not take. None while
   * the organization has LangWatch models off.
   */
  async listOffered({ organizationId }: { organizationId: string }): Promise<LangwatchModelList> {
    if (!(await this.isReleased(organizationId))) return { object: "list", data: [] };
    return langwatchModelListWire({ models: LANGWATCH_HOSTED_MODELS });
  }

  /** A key that verifies but resolves to no single project (team, organization or several). */
  private async unresolved({ token }: { token: string }): Promise<LangwatchModelsKeyResolution> {
    const verified = await this.collaborators.apiKeys.findVerifiedToken({ token });
    if (!verified) return { ok: false, code: "invalid_api_key" };
    if (!(await this.isReleased(verified.organizationId))) {
      return { ok: false, code: "langwatch_models_not_enabled" };
    }
    return { ok: false, code: "project_required" };
  }

  private isReleased(organizationId: string): Promise<boolean> {
    return this.collaborators.featureFlags.isEnabled(LANGWATCH_MODELS_RELEASE_FLAG, {
      kind: "organization",
      organizationId,
    });
  }
}

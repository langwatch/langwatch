/**
 * The Models Usage read: which projects the caller may see, the ledger read over them and the
 * fold into the page's figures. An organization admin reads every project; anyone else only
 * those they hold `gatewayUsage:view` on. Spec: specs/langwatch-models-usage.feature
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type GatewayLangWatchModelsUsage,
  GatewayLangWatchModelsNotFoundError,
  LANGWATCH_MODELS_USAGE_WINDOW_MESSAGE,
  limitLangWatchModelsUsageWindow,
} from "@langwatch/gateway-contract";
import { ValidationError } from "@langwatch/handled-error";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { GatewayLangWatchModelsSpendRepository } from "../../../repositories/gateway-langwatch-models-spend.repository.ts";
import { foldLangWatchModelsSpend } from "../../../rules/gateway-langwatch-models-spend.rules.ts";
import { isMemberNotFound } from "../../../rules/gateway-organization-peer.rules.ts";

const GATEWAY_USAGE_VIEW = "gatewayUsage:view";
const MODELS_RELEASE_FLAG = "release_ui_models_enabled";

export type Dependencies = Readonly<{
  repository: GatewayLangWatchModelsSpendRepository;
  projects: Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">;
  authz: Pick<AuthzApi, "canBatchByIds">;
  organizations: Pick<OrganizationApi, "getMember">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
}>;

export class GatewayLangWatchModelsSpendService {
  static create(dependencies: Dependencies): GatewayLangWatchModelsSpendService {
    return new GatewayLangWatchModelsSpendService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  async read({
    organizationId,
    userId,
    fromDay,
    toDay,
  }: {
    organizationId: string;
    userId: string;
    fromDay: string;
    toDay: string;
  }): Promise<GatewayLangWatchModelsUsage> {
    const window = limitLangWatchModelsUsageWindow({ fromDay, toDay });
    if (!window.isValid) throw new ValidationError(LANGWATCH_MODELS_USAGE_WINDOW_MESSAGE);
    const { projects } = this.dependencies;

    const projectIds = await projects.listIdsByOrganization({ organizationId });
    const identities = projectIds.length === 0 ? [] : await projects.listNamesByIds({ projectIds });
    const names = new Map(identities.map(({ id, name }) => [id, name]));
    const membership = await this.#membershipOf({ organizationId, userId });
    // A person outside the organization is refused whatever it holds, even with no projects.
    if (membership === "none") throw this.#denied({ organizationId });
    const isAdmin = membership === "admin";
    // A disabled seat holds no standing of its own: only a project grant lets it read.
    const mustHoldGrant = projectIds.length > 0 || membership === "disabled";

    const readable = isAdmin
      ? projectIds
      : await this.#readableProjectIds({ organizationId, userId, identities });
    if (!isAdmin && mustHoldGrant && readable.length === 0) {
      throw this.#denied({ organizationId });
    }
    // After the access decision, so a person with no access learns nothing of the release.
    if (!(await this.#isReleased({ organizationId }))) {
      throw new GatewayLangWatchModelsNotFoundError();
    }

    const groups =
      readable.length === 0
        ? []
        : await this.dependencies.repository.findGroups({
            tenantIds: readable,
            fromMs: window.fromMs,
            toMs: window.toMs,
          });
    return foldLangWatchModelsSpend({
      groups,
      coverage: readable.length === projectIds.length ? "organization" : "visible_projects",
      projectNames: names,
    });
  }

  #denied({ organizationId }: { organizationId: string }): PermissionDeniedError {
    return new PermissionDeniedError({
      permission: GATEWAY_USAGE_VIEW,
      scope: { type: "organization", id: organizationId },
      denialReason: "no-grant",
    });
  }

  #isReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.dependencies.featureFlags.isEnabled(MODELS_RELEASE_FLAG, {
      kind: "organization",
      organizationId,
    });
  }

  /** An enabled administrator, a disabled seat of any role, any other member, or no seat. */
  async #membershipOf({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<"admin" | "member" | "disabled" | "none"> {
    try {
      const member = await this.dependencies.organizations.getMember({ organizationId, userId });
      if (member.disabledAt !== null) return "disabled";
      return member.role === "ADMIN" ? "admin" : "member";
    } catch (error) {
      if (isMemberNotFound(error)) return "none";
      throw error;
    }
  }

  async #readableProjectIds({
    organizationId,
    userId,
    identities,
  }: {
    organizationId: string;
    userId: string;
    identities: readonly { id: string; teamId: string }[];
  }): Promise<string[]> {
    if (identities.length === 0) return [];
    const decided = await this.dependencies.authz.canBatchByIds({
      principal: { type: "user", id: userId },
      permission: GATEWAY_USAGE_VIEW,
      organizationId,
      teams: [...new Set(identities.map(({ teamId }) => teamId))].map((teamId) => ({ teamId })),
      projects: identities.map(({ id, teamId }) => ({ projectId: id, teamId })),
    });
    return identities.filter(({ id }) => decided.projects.get(id) === true).map(({ id }) => id);
  }
}

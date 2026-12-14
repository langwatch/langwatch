/**
 * The Models Usage read: which projects the caller may see, the ledger read over them and the
 * fold into the page's figures. An organization admin reads every project; anyone else only
 * those they hold `gatewayUsage:view` on. Spec: specs/langwatch-models-usage.feature
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type GatewayLangWatchModelsUsage,
  LANGWATCH_MODELS_USAGE_MAX_DAYS,
  readLangWatchModelsUsageWindow,
} from "@langwatch/gateway-contract";
import { ValidationError } from "@langwatch/handled-error";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { GatewayLangWatchModelsSpendRepository } from "../../../repositories/gateway-langwatch-models-spend.repository.ts";
import { foldLangWatchModelsSpend } from "../../../rules/gateway-langwatch-models-spend.rules.ts";
import { isMemberNotFound } from "../../../rules/gateway-organization-peer.rules.ts";

const GATEWAY_USAGE_VIEW = "gatewayUsage:view";

type Dependencies = Readonly<{
  repository: GatewayLangWatchModelsSpendRepository;
  projects: Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">;
  authz: Pick<AuthzApi, "canBatchByIds">;
  organizations: Pick<OrganizationApi, "getMember">;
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
    const window = readLangWatchModelsUsageWindow({ fromDay, toDay });
    if (!window.isValid || window.dayCount > LANGWATCH_MODELS_USAGE_MAX_DAYS) {
      throw new ValidationError(
        `fromDay and toDay must be UTC days, in order, at most ${LANGWATCH_MODELS_USAGE_MAX_DAYS} days apart`,
      );
    }
    const { projects } = this.dependencies;

    const projectIds = await projects.listIdsByOrganization({ organizationId });
    const identities = projectIds.length === 0 ? [] : await projects.listNamesByIds({ projectIds });
    const names = new Map(identities.map(({ id, name }) => [id, name]));
    const isAdmin = await this.#isOrganizationAdmin({ organizationId, userId });

    const readable = isAdmin
      ? projectIds
      : await this.#readableProjectIds({ organizationId, userId, identities });
    if (!isAdmin && projectIds.length > 0 && readable.length === 0) {
      throw new PermissionDeniedError({
        permission: GATEWAY_USAGE_VIEW,
        scope: { type: "organization", id: organizationId },
        denialReason: "no-grant",
      });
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

  async #isOrganizationAdmin({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    try {
      const member = await this.dependencies.organizations.getMember({ organizationId, userId });
      return member.disabledAt === null && member.role === "ADMIN";
    } catch (error) {
      if (isMemberNotFound(error)) return false;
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

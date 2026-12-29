/**
 * What a project itself, or a key reading it, may see through LangWatchQL's catalogue, and the
 * reads every reader's protections start from: the catalogue, the scope and the privacy policy.
 */
import {
  LangWatchQLProjectNotFoundError,
  type LangWatchQLCatalogueAccess,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import type { Authorization } from "@langwatch/authorization";
import type { AuthzApi, AuthzScopeRef } from "@langwatch/authz-contract";
import {
  type DataPrivacyApi,
  type EffectiveRestriction,
  isContentVisibleToKey,
  isContentVisibleToPublic,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import {
  policyProjectIdsOf,
  protectionsUnderPolicy,
  protectionsWithoutPolicy,
} from "../rules/langwatch-ql-privacy.rules.ts";
import { LWQL_CATALOG } from "../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogAccessService,
  type LwqlCataloguePrincipal,
} from "./langwatch-ql-catalog-access.service.ts";

/** The policy of the projects a read spans, or that it could not be read. */
export type PolicyRead =
  | Readonly<{ status: "read"; policy: ResolvedDataPrivacy }>
  | Readonly<{ status: "unreadable" }>;

export type ProjectScope = Extract<AuthzScopeRef, { type: "project" }>;

const logger: Pick<Logger, "error"> = createLogger("langwatch:analytics:project-protections");

type ProjectProtectionsDependencies = Readonly<{
  authz: Pick<AuthzApi, "can" | "canBatchPermissionsByIds" | "getScope">;
  dataPrivacy: Pick<DataPrivacyApi, "getResolvedForProject" | "getResolvedForProjects">;
}>;

export class ProjectProtectionsService {
  static create(dependencies: ProjectProtectionsDependencies): ProjectProtectionsService {
    return new ProjectProtectionsService(dependencies);
  }

  private readonly access: LangWatchQLCatalogAccessService;

  private constructor(private readonly dependencies: ProjectProtectionsDependencies) {
    this.access = LangWatchQLCatalogAccessService.create(dependencies);
  }

  /**
   * What the PROJECT itself may read, with nobody asking: content as a no-session caller sees it,
   * and the whole catalogue, because the job IS the project.
   */
  async resolve({
    projectId,
    apiKeyId,
    authorization,
  }: {
    projectId: string;
    /** The key a chart is read with: a rule's audience may name it. */
    apiKeyId?: string;
    /** The key's proof: on an aggregate, its members' policies count too. */
    authorization?: Authorization;
  }): Promise<LangWatchQLProtections> {
    const catalogue = await this.catalogueFor({
      principal: { type: "project" },
      scope: await this.projectScope(projectId),
    });
    return this.publicProtections({
      projectIds: policyProjectIdsOf({ projectId, authorization }),
      catalogue,
      ...(apiKeyId === undefined ? {} : { apiKeyId }),
    });
  }

  /** The whole project with no rule applied; the privacy policy is not asked. */
  async resolveWithoutPolicy({
    projectId,
  }: {
    projectId: string;
  }): Promise<LangWatchQLProtections> {
    const catalogue = await this.catalogueFor({
      principal: { type: "project" },
      scope: await this.projectScope(projectId),
    });
    return {
      canSeeCosts: catalogue.permissions.includes("cost:view"),
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      contentCategories: { tools: { canSee: true } },
      catalogue,
    };
  }

  /** Content as the public sees it, or as a key does that a rule's audience names (ADR-208). */
  async publicProtections({
    projectIds,
    catalogue,
    apiKeyId,
  }: {
    projectIds: readonly string[];
    catalogue: LangWatchQLCatalogueAccess;
    apiKeyId?: string;
  }): Promise<LangWatchQLProtections> {
    const read = await this.readPolicy(projectIds);
    if (read.status === "unreadable") {
      return { ...protectionsWithoutPolicy({ catalogue }), isContentPolicyUnreadable: true };
    }
    const canSee = (restriction: EffectiveRestriction) =>
      apiKeyId === undefined
        ? isContentVisibleToPublic(restriction)
        : isContentVisibleToKey(restriction, { apiKeyId });
    return protectionsUnderPolicy({ policy: read.policy, canSee, catalogue });
  }

  /** The whole LangWatchQL catalogue, resolved for this principal at this project. */
  catalogueFor({
    principal,
    scope,
  }: {
    principal: LwqlCataloguePrincipal;
    scope: ProjectScope;
  }): Promise<LangWatchQLCatalogueAccess> {
    return this.access.resolveAccessibleCatalog({ principal, scope, catalog: LWQL_CATALOG });
  }

  /** The project's place in its organization, as authz knows it; a vanished project refuses. */
  async projectScope(projectId: string): Promise<ProjectScope> {
    const scope = await this.dependencies.authz.getScope({ projectId });
    if (scope.type !== "project") {
      throw new LangWatchQLProjectNotFoundError();
    }
    return scope;
  }

  /**
   * One project's policy, or the strictest across several (an aggregate and its members). A
   * policy that cannot be read hides captured content.
   */
  async readPolicy(projectIds: readonly string[]): Promise<PolicyRead> {
    const [projectId] = projectIds;
    const { dataPrivacy } = this.dependencies;
    try {
      if (projectIds.length > 1) {
        return { status: "read", policy: await dataPrivacy.getResolvedForProjects({ projectIds }) };
      }
      if (projectId === undefined) return { status: "unreadable" };
      return { status: "read", policy: await dataPrivacy.getResolvedForProject({ projectId }) };
    } catch (error) {
      logger.error(
        { error, projectIds },
        "data-privacy policy resolution failed; hiding captured content (fail-closed)",
      );
      return { status: "unreadable" };
    }
  }
}

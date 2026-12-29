import {
  LangWatchQLProjectNotFoundError,
  type LangWatchQLCatalogueAccess,
  type LangWatchQLProtections,
  type LangWatchQLRunCaller,
  type LangWatchQLStatementSaver,
} from "@langwatch/analytics-contract";
/**
 * What one caller may read of a project through LangWatchQL's catalogue: the tables and columns
 * their grants unlock (AuthZ), and captured content from the SAME resolved data-privacy policy the
 * trace stack redacts by, so a chart never disagrees with the traces.
 */
import {
  projectIdsReadBy,
  type Authorization,
  type RestCredentialPrincipal,
} from "@langwatch/authorization";
import type { AuthzApi, AuthzScopeRef } from "@langwatch/authz-contract";
import {
  askViewerRolePermissions,
  compileAttributePattern,
  isContentVisible,
  isContentVisibleToKey,
  isContentVisibleToPublic,
  needsOwnerFact,
  needsRoleEverywhere,
  ownsEveryGovernedProject,
  restrictedAttributeRules,
  viewerFactsFrom,
  type ContentCategory,
  type DataPrivacyApi,
  type EffectiveRestriction,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { attributePatternsCovered } from "@langwatch/trace-contract";

import { LWQL_CATALOG } from "../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogAccessService,
  type LwqlCataloguePrincipal,
} from "./langwatch-ql-catalog-access.service.ts";

type ProjectScope = Extract<AuthzScopeRef, { type: "project" }>;

/** Costs are the catalogue's own `cost:view`, held or not. */
function holdsCostView(catalogue: LangWatchQLCatalogueAccess): boolean {
  return catalogue.permissions.includes("cost:view");
}

/** Hidden while the policy cannot be read: named, as an unnamed category reads as visible. */
const UNREADABLE_POLICY_CATEGORIES = {
  tools: { canSee: false },
  restricted: { canSee: false },
} as const;

/** What the policy may hide from a LangWatchQL caller: its content gates, each attribute rule. */
function restrictionsOf(policy: ResolvedDataPrivacy): EffectiveRestriction[] {
  const { input, output, system, tools } = policy.categories;
  return [input, output, system, tools, ...restrictedAttributeRules(policy)];
}

/** Every attribute, for a caller whose policy could not be read. */
const EVERY_ATTRIBUTE = ["*"];

/** The custom attributes the policy restricts from a reader, absent when it hides none. */
function hiddenAttributesOf({
  policy,
  canSee,
}: {
  policy: ResolvedDataPrivacy;
  canSee: (restriction: EffectiveRestriction) => boolean;
}): Pick<LangWatchQLProtections, "hiddenAttributes"> {
  const hidden = restrictedAttributeRules(policy).filter((rule) => !canSee(rule));
  const patterns = hidden.flatMap(({ pattern }) =>
    attributePatternsCovered({ pattern, compile: compileAttributePattern }),
  );
  return hidden.length === 0 ? {} : { hiddenAttributes: [...new Set(patterns)] };
}

/**
 * What the policy shows a reader beyond input and output. `restricted` follows the attributes
 * hidden from this very reader, so the two gates on a correction's patch always agree.
 */
function beyondInputAndOutput({
  policy,
  canSee,
}: {
  policy: ResolvedDataPrivacy;
  canSee: (restriction: EffectiveRestriction) => boolean;
}): Pick<LangWatchQLProtections, "contentCategories" | "hiddenAttributes"> {
  const { system, tools } = policy.categories;
  const hidden = hiddenAttributesOf({ policy, canSee });
  const seesRestricted = canSee(system) && hidden.hiddenAttributes === undefined;
  return {
    contentCategories: {
      tools: { canSee: canSee(tools) },
      restricted: { canSee: seesRestricted },
    },
    ...hidden,
  };
}

const logger: Pick<Logger, "error"> = createLogger("langwatch:analytics:workbench-protections");

export type WorkbenchProtectionsDependencies = Readonly<{
  authz: Pick<
    AuthzApi,
    | "can"
    | "canBatchPermissionsByIds"
    | "getScope"
    | "getAccessBreakdown"
    | "hasPermission"
    | "hasApiKeyPermission"
    | "canBatchByIds"
  >;
  dataPrivacy: Pick<DataPrivacyApi, "getResolvedForProject" | "getResolvedForProjects">;
  projects: Pick<ProjectApi, "findById">;
}>;

/** The protections a member, a credential or the project itself reads LangWatchQL under. */
export class WorkbenchProtectionsService {
  static create(dependencies: WorkbenchProtectionsDependencies): WorkbenchProtectionsService {
    return new WorkbenchProtectionsService(dependencies);
  }

  private readonly access: LangWatchQLCatalogAccessService;

  private constructor(private readonly dependencies: WorkbenchProtectionsDependencies) {
    this.access = LangWatchQLCatalogAccessService.create(dependencies);
  }

  /**
   * Resolves what a signed-in project member may see on the Workbench. Fail-closed: a
   * data-privacy read that throws must hide captured content rather than default it open --
   * a resolver or database failure narrows what a member can see, never widens it.
   */
  async resolveMemberProtections(input: {
    userId: string;
    projectId: string;
    /** The read's proof: the policy is the strictest across it and `projectId` (ADR-177 d9). */
    authorization?: Authorization;
  }): Promise<LangWatchQLProtections> {
    return this.memberProtections({ ...input, loaded: undefined });
  }

  /** `loaded` is the read's own project when the caller already holds it, saving a re-read. */
  private async memberProtections(input: {
    userId: string;
    projectId: string;
    authorization?: Authorization;
    loaded: Project | undefined;
    /** False for an access token, whose run records its look and whose catalogue is none. */
    recordsLook?: boolean;
  }): Promise<LangWatchQLProtections> {
    const { authz } = this.dependencies;
    const { userId, projectId } = input;
    const policyProjectIds = input.authorization
      ? [...new Set([projectId, ...projectIdsReadBy(input.authorization, "analytics:view")])]
      : [projectId];
    const scope = await this.projectScope(projectId);
    const askAt = (at: string) =>
      askViewerRolePermissions((permission) =>
        authz.hasPermission({
          userId,
          permission,
          projectId: at,
          recordsLook: input.recordsLook,
        }),
      );
    const [catalogue, held, policy] = await Promise.all([
      this.catalogueFor({ principal: { type: "user", id: userId }, scope }),
      askAt(projectId),
      this.policyFor(policyProjectIds),
    ]);
    const canSeeCosts = holdsCostView(catalogue);
    if (!policy) {
      return {
        canSeeCosts,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        contentCategories: UNREADABLE_POLICY_CATEGORIES,
        hiddenAttributes: EVERY_ATTRIBUTE,
        catalogue,
      };
    }

    const restrictions = restrictionsOf(policy);
    const others = policyProjectIds.filter((id) => id !== projectId);
    const [heldElsewhere, isProjectOwner, groupIds] = await Promise.all([
      restrictions.some(needsRoleEverywhere) ? Promise.all(others.map(askAt)) : Promise.resolve([]),
      needsOwnerFact({ restrictions, isMember: held["traces:view"] })
        ? this.ownsEvery({ userId, projectIds: policyProjectIds, loaded: input.loaded })
        : Promise.resolve(false),
      this.groupIdsFor({ policy, userId, scope }),
    ]);
    const viewer = viewerFactsFrom({ held, heldElsewhere, isProjectOwner, groupIds });
    const canSee = (restriction: EffectiveRestriction) => isContentVisible(restriction, viewer);
    const visible = (category: ContentCategory) => canSee(policy.categories[category]);

    return {
      canSeeCosts,
      canSeeCapturedInput: visible("input"),
      canSeeCapturedOutput: visible("output"),
      ...beyondInputAndOutput({ policy, canSee }),
      catalogue,
    };
  }

  /**
   * The restricted tenant identity a member's own LangWatchQL statement runs as, with their
   * protections. Reads the project through the SAME peer the rollout gate reads -- never a raw
   * Prisma client -- and refuses with `project_not_found` when it no longer exists.
   */
  async resolveRunCaller(input: {
    userId: string;
    projectId: string;
    authorization?: Authorization;
  }): Promise<LangWatchQLRunCaller> {
    const project = await this.dependencies.projects.findById(input.projectId);
    if (!project) {
      throw new LangWatchQLProjectNotFoundError();
    }
    const protections = await this.memberProtections({ ...input, loaded: project });
    return { project: { id: project.id, lwqlKey: project.lwqlKey }, protections };
  }

  /**
   * What a REST credential may see. A project-bound access token reads as its person. A key
   * reads content as the public unless a rule's audience names it (ADR-208); its catalogue is
   * the KEY's own grants, bounded by its owner's. A legacy key reads it all.
   */
  async resolveApiKeyProtections(input: {
    projectId: string;
    credential: RestCredentialPrincipal;
  }): Promise<LangWatchQLProtections> {
    const { credential } = input;
    if (credential.kind === "cliAccessToken") {
      return this.memberProtections({
        userId: credential.userId,
        projectId: input.projectId,
        loaded: undefined,
        recordsLook: false,
      });
    }
    const catalogue =
      credential.kind === "apiKey"
        ? await this.catalogueFor({
            principal: { type: "apiKey", id: credential.apiKeyId },
            scope: {
              type: "project",
              id: credential.projectId,
              teamId: credential.teamId,
              organizationId: credential.organizationId,
            },
          })
        : await this.catalogueFor({
            principal: { type: "project" },
            scope: await this.projectScope(input.projectId),
          });
    return this.publicProtections({
      projectId: input.projectId,
      catalogue,
      ...(credential.kind === "apiKey" ? { apiKeyId: credential.apiKeyId } : {}),
    });
  }

  /**
   * What the PROJECT itself may read, with nobody asking: content as a no-session
   * caller sees it, and the whole catalogue, because the job IS the project.
   */
  async resolveProjectProtections(input: { projectId: string }): Promise<LangWatchQLProtections> {
    const catalogue = await this.catalogueFor({
      principal: { type: "project" },
      scope: await this.projectScope(input.projectId),
    });
    return this.publicProtections({ projectId: input.projectId, catalogue });
  }

  /**
   * The project's own view, less the cost a saver may not see. The rest stays the project's, so
   * whoever may save an automation needs no permission of its own for each view. The tools gate is
   * included, unless the statement is judged as its background run reads it.
   */
  async resolveSavedStatementProtections({
    projectId,
    saver,
    isBackgroundRun = false,
  }: {
    projectId: string;
    saver?: LangWatchQLStatementSaver | undefined;
    isBackgroundRun?: boolean;
  }): Promise<LangWatchQLProtections> {
    const [project, own] = await Promise.all([
      isBackgroundRun
        ? this.resolveSavedBackgroundQueryProtections({ projectId })
        : this.resolveProjectProtections({ projectId }),
      saver && this.saverProtections({ projectId, saver }),
    ]);
    if (!own || own.canSeeCosts) return project;
    const permissions = project.catalogue.permissions.filter((held) => held !== "cost:view");
    return { ...project, canSeeCosts: false, catalogue: { permissions } };
  }

  /** What whoever saves a statement may read themselves. Asking is no look inside the project. */
  private saverProtections({
    projectId,
    saver,
  }: {
    projectId: string;
    saver: LangWatchQLStatementSaver;
  }): Promise<LangWatchQLProtections> {
    if ("credential" in saver) {
      return this.resolveApiKeyProtections({ projectId, credential: saver.credential });
    }
    return this.memberProtections({
      userId: saver.userId,
      projectId,
      loaded: undefined,
      recordsLook: false,
    });
  }

  /**
   * The project's own view with tool calls visible, for a saved query's background run. Input and
   * output stay gated, and every column or function gated on tools is gated on one of them too.
   * Temporary: remove once background runs apply the tools gate.
   */
  async resolveSavedBackgroundQueryProtections(input: {
    projectId: string;
  }): Promise<LangWatchQLProtections> {
    const protections = await this.resolveProjectProtections(input);
    return {
      ...protections,
      contentCategories: { ...protections.contentCategories, tools: { canSee: true } },
    };
  }

  /**
   * The whole project with no rule applied, for a statement whose text is LangWatch's own and
   * whose rows only a worker reads. The privacy policy is not asked, so it cannot stop one.
   */
  async resolveSystemStatementProtections(input: {
    projectId: string;
  }): Promise<LangWatchQLProtections> {
    const catalogue = await this.catalogueFor({
      principal: { type: "project" },
      scope: await this.projectScope(input.projectId),
    });
    return {
      canSeeCosts: holdsCostView(catalogue),
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      contentCategories: { tools: { canSee: true } },
      catalogue,
    };
  }

  /**
   * One permission, asked of the CREDENTIAL rather than of whoever holds it. Asking is no look
   * inside a personal project (ADR-272): whoever then reads records it.
   */
  keyPermitted(input: {
    credential: RestCredentialPrincipal;
    permission: "cost:view" | "analytics:view";
  }): Promise<boolean> {
    const { credential, permission } = input;
    if (credential.kind === "cliAccessToken") {
      return this.dependencies.authz.can({
        principal: { type: "user", id: credential.userId },
        permission,
        scope: {
          type: "project",
          id: credential.projectId,
          teamId: credential.teamId,
          organizationId: credential.organizationId,
        },
        recordsLook: false,
      });
    }
    if (credential.kind !== "apiKey") return Promise.resolve(true);

    return this.dependencies.authz.hasApiKeyPermission({
      apiKeyId: credential.apiKeyId,
      userId: credential.userId,
      organizationId: credential.organizationId,
      scope: { type: "project", id: credential.projectId, teamId: credential.teamId },
      permission,
      recordsLook: false,
    });
  }

  private async publicProtections({
    projectId,
    catalogue,
    apiKeyId,
  }: {
    projectId: string;
    catalogue: LangWatchQLCatalogueAccess;
    /** The reading key: a rule's audience may name it (ADR-208). */
    apiKeyId?: string;
  }): Promise<LangWatchQLProtections> {
    const canSeeCosts = holdsCostView(catalogue);
    const policy = await this.policyFor([projectId]);
    if (!policy) {
      return {
        canSeeCosts,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        contentCategories: UNREADABLE_POLICY_CATEGORIES,
        hiddenAttributes: EVERY_ATTRIBUTE,
        catalogue,
        isContentPolicyUnreadable: true,
      };
    }

    const canSee = (restriction: EffectiveRestriction) =>
      apiKeyId === undefined
        ? isContentVisibleToPublic(restriction)
        : isContentVisibleToKey(restriction, { apiKeyId });
    const { input, output } = policy.categories;
    return {
      canSeeCosts,
      canSeeCapturedInput: canSee(input),
      canSeeCapturedOutput: canSee(output),
      ...beyondInputAndOutput({ policy, canSee }),
      catalogue,
    };
  }

  /** Ownership read the one shared way; `loaded` saves re-reading the read's own project. */
  private ownsEvery(input: {
    userId: string;
    projectIds: readonly string[];
    loaded: Project | undefined;
  }): Promise<boolean> {
    const { loaded } = input;
    return ownsEveryGovernedProject({
      userId: input.userId,
      projectIds: input.projectIds,
      ownerOf: async (projectId) =>
        loaded?.id === projectId
          ? loaded.ownerUserId
          : (await this.dependencies.projects.findById(projectId))?.ownerUserId,
      onLookupFailure: (error) =>
        logger.error(
          { error, projectIds: input.projectIds },
          "project owner resolution failed; treating the member as not the owner (fail-closed)",
        ),
    });
  }

  /** The whole LangWatchQL catalogue, resolved for this principal at this project. */
  private catalogueFor({
    principal,
    scope,
  }: {
    principal: LwqlCataloguePrincipal;
    scope: ProjectScope;
  }): Promise<LangWatchQLCatalogueAccess> {
    return this.access.resolveAccessibleCatalog({ principal, scope, catalog: LWQL_CATALOG });
  }

  /** The project's place in its organization, as authz knows it; a vanished project refuses. */
  private async projectScope(projectId: string): Promise<ProjectScope> {
    const scope = await this.dependencies.authz.getScope({ projectId });
    if (scope.type !== "project") {
      throw new LangWatchQLProjectNotFoundError();
    }
    return scope;
  }

  /**
   * The member's groups in the organization, read only when a rule's audience names a group.
   * Fail-closed: a read that throws answers no groups, which can only narrow what they see.
   */
  private async groupIdsFor({
    policy,
    userId,
    scope,
  }: {
    policy: ResolvedDataPrivacy;
    userId: string;
    scope: ProjectScope;
  }): Promise<string[]> {
    if (restrictionsOf(policy).every(({ audience }) => audience.groupIds.length === 0)) return [];
    try {
      const breakdown = await this.dependencies.authz.getAccessBreakdown({
        organizationId: scope.organizationId,
        userId,
        userName: null,
        userEmail: null,
      });
      return breakdown.groups.map((group) => group.id);
    } catch (error) {
      logger.error(
        { error, projectId: scope.id },
        "group membership read failed; content audiences by group stay closed (fail-closed)",
      );
      return [];
    }
  }

  /**
   * One project's policy, or the strictest across several (an aggregate and its members); none
   * when resolution failed, which hides captured content.
   */
  private async policyFor(projectIds: readonly string[]): Promise<ResolvedDataPrivacy | undefined> {
    const [projectId] = projectIds;
    try {
      if (projectIds.length > 1) {
        return await this.dependencies.dataPrivacy.getResolvedForProjects({ projectIds });
      }
      return projectId === undefined
        ? undefined
        : await this.dependencies.dataPrivacy.getResolvedForProject({ projectId });
    } catch (error) {
      logger.error(
        { error, projectIds },
        "data-privacy policy resolution failed; hiding captured content (fail-closed)",
      );
      return undefined;
    }
  }
}

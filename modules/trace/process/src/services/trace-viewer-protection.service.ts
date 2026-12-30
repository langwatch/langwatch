import { isUpgradeInProgress } from "@langwatch/api";
import type { Authorization, PrincipalRef } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  askViewerRolePermissions,
  compileAttributePattern,
  describeAudience,
  EMPTY_AUDIENCE,
  isContentVisible,
  isContentVisibleToKey,
  isContentVisibleToPublic,
  needsOwnerFact,
  needsRoleEverywhere,
  restrictedAttributeRules,
  ownsEveryGovernedProject,
  viewerFactsFrom,
  type ContentCategory,
  type EffectiveRestriction,
  type ResolvedDataPrivacy,
  type DataPrivacyApi,
  type HeldRolePermissions,
  type ViewerFacts,
  type ViewerRolePermission,
} from "@langwatch/data-privacy-contract";
import type { PlanProvider } from "@langwatch/entitlement-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { attributePatternsCovered, type Protections } from "@langwatch/trace-contract";

import { policyProjectIdsOf } from "../rules/policy-project-ids.rules.ts";
import {
  type VisibilityWindow,
  VisibilityWindowService,
} from "./trace-visibility-window.service.ts";

export type TraceViewerProtectionOptions = Readonly<{
  authz: AuthzApi;
  projects: ProjectApi;
  plans: PlanProvider;
  dataPrivacy: DataPrivacyApi;
  fallbackVisibilityDays: number;
  now?: () => number;
  logger?: Logger;
}>;

export class TraceViewerProtectionService {
  static create(options: TraceViewerProtectionOptions): TraceViewerProtectionService {
    return new TraceViewerProtectionService(options);
  }

  private readonly window: VisibilityWindowService;
  private readonly logger: Logger;
  private readonly now: () => number;

  private constructor(private readonly options: TraceViewerProtectionOptions) {
    this.window = VisibilityWindowService.create(options.plans);
    this.logger = options.logger ?? createLogger("langwatch:trace:protections");
    this.now = options.now ?? Date.now;
  }

  /** Failing closed teases old content but withholds nothing: an outage never hides new traces. */
  async getVisibilityWindow(projectId: string): Promise<VisibilityWindow> {
    const dayMs = 24 * 60 * 60 * 1000;
    const failClosed = (): VisibilityWindow => ({
      visibilityCutoffMs: this.now() - this.options.fallbackVisibilityDays * dayMs,
      withheldFromMs: null,
      overPlan: null,
    });
    try {
      const project = await this.options.projects.findWithTeam(projectId);
      const organizationId = project?.team?.organizationId;
      if (!organizationId) {
        this.logger.error(
          { projectId },
          "visibility window failing closed: project resolves to no organization",
        );
        return failClosed();
      }
      return await this.window.getVisibilityWindow({ organizationId });
    } catch (error) {
      this.logger[isUpgradeInProgress(error) ? "info" : "error"](
        { projectId, error },
        "visibility window failing closed: plan resolution failed",
      );
      return failClosed();
    }
  }

  /** Credential redactions: an access token (a `user` principal) reads content as its person,
   * a key as the public unless a rule's audience names it (ADR-208); costs are the credential's
   * own grant. A legacy key sees costs. */
  async resolveForApiKey(
    input: Readonly<{
      projectId: string;
      principal: PrincipalRef | null;
      authorization?: Authorization;
      /** False outside the token's own project: there it reads as the public. */
      readsAsPerson?: boolean;
    }>,
  ): Promise<Protections> {
    const personId =
      input.readsAsPerson !== false && input.principal?.type === "user"
        ? input.principal.id
        : void 0;
    const proof = input.authorization;
    const keyId = input.principal?.type === "apiKey" ? input.principal.id : void 0;
    // The proof's other projects fold their policies in, for a person and a named key alike.
    const ownProof =
      (personId && proof?.principal.type === "user" && proof.principal.id === personId) ||
      (keyId && proof?.principal.type === "apiKey" && proof.principal.id === keyId);
    const [protections, canSeeCosts] = await Promise.all([
      this.resolve({
        projectId: input.projectId,
        userId: personId,
        publiclyShared: false,
        ...(ownProof ? { authorization: proof } : {}),
        ...(keyId ? { apiKeyId: keyId } : {}),
      }),
      this.keyPermitted(input),
    ]);
    return { ...protections, canSeeCosts };
  }

  /** One permission, asked of the CREDENTIAL rather than of whoever holds it. */
  private async keyPermitted(
    input: Readonly<{ projectId: string; principal: PrincipalRef | null }>,
  ): Promise<boolean> {
    if (input.principal === null) return true;
    const project = await this.options.projects.findIdentity(input.projectId);
    if (!project) return false;

    return this.options.authz.can({
      principal: input.principal,
      permission: "cost:view",
      scope: {
        type: "project",
        id: project.id,
        teamId: project.teamId,
        organizationId: project.organizationId,
      },
    });
  }

  async resolve(
    input: Readonly<{
      projectId: string;
      userId: string | undefined;
      publiclyShared: boolean;
      /** The read's proof: the policy is the strictest across it and `projectId` (ADR-177 d9). */
      authorization?: Authorization;
      /** The reading key, when an API key reads: a rule's audience may name it (ADR-208). */
      apiKeyId?: string;
    }>,
  ): Promise<Protections> {
    const policyProjectIds = policyProjectIdsOf(input);
    const [canSeeCosts, held, window] = await Promise.all([
      this.permitted(input, "cost:view"),
      this.heldAt({ ...input, at: input.projectId }),
      this.getVisibilityWindow(input.projectId),
    ]);

    const policy = await this.policyOrNull({
      projectIds: policyProjectIds,
      projectId: input.projectId,
    });
    if (!policy) return { ...closedProtections(canSeeCosts), policyUnresolved: true, ...window };

    const restrictions = restrictionsOf(policy);
    const [heldElsewhere, isProjectOwner] = await Promise.all([
      restrictions.some(needsRoleEverywhere)
        ? Promise.all(
            policyProjectIds
              .filter((id) => id !== input.projectId)
              .map((at) => this.heldAt({ ...input, at })),
          )
        : Promise.resolve([]),
      needsOwnerFact({ restrictions, isMember: held["traces:view"] })
        ? this.isProjectOwner({ userId: input.userId, projectIds: policyProjectIds })
        : Promise.resolve(false),
    ]);
    const canSee = await this.viewerSight({
      policy,
      projectId: input.projectId,
      userId: input.userId,
      anonymous: input.publiclyShared || input.userId === undefined,
      apiKeyId: input.publiclyShared ? undefined : input.apiKeyId,
      held,
      heldElsewhere,
      isProjectOwner,
    });

    return { ...protectionsFrom({ canSeeCosts, canSee, policy }), ...window };
  }

  /**
   * A system reader standing in for the project's Admins, the scenario judge on its own run's trace
   * (ADR-229): a restricted category opens where Admins or all members are its audience. Content
   * restricted to no one, or to another role or group only, and custom attribute rules stay hidden.
   */
  async resolveAsAdmins(input: Readonly<{ projectId: string }>): Promise<Protections> {
    const [policy, window] = await Promise.all([
      this.policyOrNull({ projectIds: [input.projectId], projectId: input.projectId }),
      this.getVisibilityWindow(input.projectId),
    ]);
    if (!policy) return { ...closedProtections(true), ...window };

    const protections = protectionsFrom({
      canSeeCosts: true,
      canSee: (restriction) => isContentVisible(restriction, PROJECT_ADMIN),
      canSeeAttribute: () => false,
      policy,
    });
    return { ...protections, ...window };
  }

  /** The policy governing a read, or null when it cannot be resolved: the caller fails closed. */
  private async policyOrNull(
    input: Readonly<{ projectIds: string[]; projectId: string }>,
  ): Promise<ResolvedDataPrivacy | null> {
    try {
      return await this.options.dataPrivacy.getResolvedForProjects({
        projectIds: input.projectIds,
      });
    } catch (error) {
      this.logger.error(
        { error, projectId: input.projectId },
        "data-privacy policy resolution failed; hiding captured content (fail-closed)",
      );
      return null;
    }
  }

  /** What this viewer may see, asked of any one restriction of the policy. */
  private async viewerSight({
    policy,
    projectId,
    userId,
    anonymous,
    apiKeyId,
    held,
    heldElsewhere,
    isProjectOwner,
  }: {
    policy: ResolvedDataPrivacy;
    projectId: string;
    userId: string | undefined;
    anonymous: boolean;
    apiKeyId: string | undefined;
    held: HeldRolePermissions;
    heldElsewhere: readonly HeldRolePermissions[];
    isProjectOwner: boolean;
  }): Promise<(restriction: EffectiveRestriction) => boolean> {
    const groupIds = anonymous ? [] : await this.groupIdsFor({ policy, projectId, userId });
    const viewer = viewerFactsFrom({ held, heldElsewhere, isProjectOwner, groupIds });

    return (restriction) =>
      anonymous ? anonymousCanSee(restriction, apiKeyId) : isContentVisible(restriction, viewer);
  }

  /** Ownership read the one shared way, over every project whose policy governs the read. */
  private isProjectOwner(
    input: Readonly<{ userId: string | undefined; projectIds: string[] }>,
  ): Promise<boolean> {
    return ownsEveryGovernedProject({
      userId: input.userId,
      projectIds: input.projectIds,
      ownerOf: async (projectId) =>
        (await this.options.projects.findWithTeam(projectId))?.ownerUserId,
      onLookupFailure: (error) =>
        this.logger.error(
          { projectIds: input.projectIds, error },
          "project owner resolution failed; treating the viewer as not the owner (fail-closed)",
        ),
    });
  }

  /** The viewer's role permissions at one project the read spans. */
  private heldAt(
    input: Readonly<{ at: string; userId: string | undefined }>,
  ): Promise<HeldRolePermissions> {
    return askViewerRolePermissions((permission) =>
      this.permitted({ projectId: input.at, userId: input.userId }, permission),
    );
  }

  /**
   * The member's groups in the organization, read only when a rule's audience names a group.
   * Fail-closed: a read that throws answers no groups, which can only narrow what they see.
   */
  private async groupIdsFor({
    policy,
    projectId,
    userId,
  }: {
    policy: ResolvedDataPrivacy;
    projectId: string;
    userId: string | undefined;
  }): Promise<string[]> {
    const namesGroup = restrictionsOf(policy).some(({ audience }) => audience.groupIds.length > 0);
    if (userId === undefined || !namesGroup) return [];
    try {
      const project = await this.options.projects.findWithTeam(projectId);
      const organizationId = project?.team?.organizationId;
      if (!organizationId) return [];
      const breakdown = await this.options.authz.getAccessBreakdown({
        organizationId,
        userId,
        userName: null,
        userEmail: null,
      });
      return breakdown.groups.map((group) => group.id);
    } catch (error) {
      this.logger.error(
        { projectId, error },
        "group membership read failed; content audiences by group stay closed (fail-closed)",
      );
      return [];
    }
  }

  private permitted(
    input: Readonly<{ projectId: string; userId: string | undefined }>,
    permission: "cost:view" | ViewerRolePermission,
  ): Promise<boolean> {
    if (input.userId === undefined) return Promise.resolve(false);
    return this.options.authz.hasPermission({
      userId: input.userId,
      permission,
      projectId: input.projectId,
    });
  }
}

const CONTENT_CATEGORIES = ["input", "output", "system", "tools"] as const;

/** Everything the policy may hide from a reader: each content category, each attribute rule. */
function restrictionsOf(policy: ResolvedDataPrivacy): EffectiveRestriction[] {
  return [
    ...CONTENT_CATEGORIES.map((category) => policy.categories[category]),
    ...restrictedAttributeRules(policy),
  ];
}

/** An Admin of the read's project and nothing more: no owner, no other role, no group. */
const PROJECT_ADMIN: ViewerFacts = {
  isAdmin: true,
  isMember: true,
  isMemberRole: false,
  isViewer: false,
  isProjectOwner: false,
  groupIds: [],
};

/** Every captured category and attribute hidden, for a read whose policy did not resolve. */
function closedProtections(canSeeCosts: boolean): Protections {
  return {
    canSeeCosts,
    canSeeCapturedInput: false,
    canSeeCapturedOutput: false,
    capturedInputVisibleTo: null,
    capturedOutputVisibleTo: null,
    contentCategories: uniformContentCategories(false),
    hiddenAttributes: [{ pattern: "*", visibleTo: "members of this project" }],
  };
}

/** The protections a resolved policy and the viewer's sight make, before the plan window. */
function protectionsFrom({
  canSeeCosts,
  canSee,
  canSeeAttribute = canSee,
  policy,
}: {
  canSeeCosts: boolean;
  canSee: (restriction: EffectiveRestriction) => boolean;
  /** The same for a custom attribute rule, where the reader is held to a stricter answer. */
  canSeeAttribute?: (restriction: EffectiveRestriction) => boolean;
  policy: ResolvedDataPrivacy;
}): Protections {
  const categories = Object.fromEntries(
    CONTENT_CATEGORIES.map((category) => {
      const resolved = policy.categories[category];
      return [
        category,
        { canSee: canSee(resolved), restrictVisibleTo: formatRestrictLabel(resolved) },
      ];
    }),
  ) as Protections["contentCategories"];
  // Hidden rules first: where two rules match one attribute, it is hidden if either hides it.
  const attributes = restrictedAttributeRules(policy)
    .flatMap((rule) => {
      const visibleTo = describeAudience(rule.audience, { groups: {} });
      const canSeeRule = canSeeAttribute(rule);
      return attributePatternsCovered({
        pattern: rule.pattern,
        compile: compileAttributePattern,
      }).map((pattern) => ({ pattern, visibleTo, canSee: canSeeRule }));
    })
    .toSorted((left, right) => Number(left.canSee) - Number(right.canSee));
  return {
    canSeeCosts,
    canSeeCapturedInput: categories?.input.canSee ?? false,
    canSeeCapturedOutput: categories?.output.canSee ?? false,
    capturedInputVisibleTo: categories?.input.restrictVisibleTo ?? null,
    capturedOutputVisibleTo: categories?.output.restrictVisibleTo ?? null,
    contentCategories: categories,
    hiddenAttributes: attributes.flatMap(({ pattern, visibleTo, canSee: isVisible }) =>
      isVisible ? [] : [{ pattern, visibleTo }],
    ),
    restrictedAttributes: attributes,
  };
}

function uniformContentCategories(canSee: boolean): Protections["contentCategories"] {
  return Object.fromEntries(
    CONTENT_CATEGORIES.map((category: ContentCategory) => [
      category,
      { canSee, restrictVisibleTo: null },
    ]),
  ) as Protections["contentCategories"];
}

/** Who may read a category a rule limits; dropped content, stored before the rule, no one may. */
function formatRestrictLabel(category: EffectiveRestriction): string | null {
  if (category.disposition === "capture") return null;
  const audience = category.disposition === "drop" ? EMPTY_AUDIENCE : category.audience;

  return describeAudience(audience, { groups: {} });
}

/** No person reads: a key sees what a rule names it for (ADR-208), anyone else as the public. */
function anonymousCanSee(restriction: EffectiveRestriction, apiKeyId: string | undefined): boolean {
  return apiKeyId === undefined
    ? isContentVisibleToPublic(restriction)
    : isContentVisibleToKey(restriction, { apiKeyId });
}

// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PersonaHomeResolverService,
  type PersonaResolution,
  type PersonaResolverInput,
} from "@langwatch/enterprise-governance-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type OrganizationApi,
  OrganizationUserRole,
  WAITING_FOR_TEAM_ACCESS_PATH,
} from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { DefaultGovernanceSetupStateService } from "../../../services/governance-setup-state.service.ts";

type PersonaHomePeers = {
  setupState: Pick<DefaultGovernanceSetupStateService, "resolve">;
  projects: Pick<ProjectApi, "findSharedProjectSlugs">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  permissions: Pick<AuthzApi, "getDecision">;
  users: Pick<UserApi, "findLastHomePath">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  organizations: Pick<OrganizationApi, "findPrimaryIntent" | "findMemberById">;
  isSaas: boolean;
};

/** Main's `governance.resolveHome`: every signal gathered, then the pure persona policy. */
export class PersonaHomeService {
  private constructor(
    private readonly peers: PersonaHomePeers,
    private readonly resolver: PersonaHomeResolverService,
  ) {}

  static create(peers: PersonaHomePeers): PersonaHomeService {
    return new PersonaHomeService(peers, PersonaHomeResolverService.create());
  }

  async resolve({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<PersonaResolution> {
    const { setupState, projects, entitlements, permissions, users, featureFlags, organizations } =
      this.peers;
    const [state, memberSlugs, plan, manage, lastHomePath, hasGovernanceUi, intent, member] =
      await Promise.all([
        setupState.resolve(organizationId),
        projects.findSharedProjectSlugs({ organizationId, memberUserId: userId, limit: 1 }),
        entitlements.getActivePlan({ organizationId, operator: { id: userId } }).catch(() => null),
        permissions.getDecision({
          userId,
          permission: "organization:manage",
          scope: { tier: "organization", id: organizationId },
        }),
        users.findLastHomePath({ id: userId }),
        featureFlags
          .isEnabled("release_ui_ai_governance_enabled", {
            kind: "organization",
            organizationId,
            userId,
          })
          .catch(() => false),
        organizations.findPrimaryIntent(organizationId).catch(() => null),
        organizations.findMemberById({ organizationId, userId }, { id: userId }).catch(() => null),
      ]);
    const planHome = this.planHomeOf(member);
    const reachesEveryProject =
      memberSlugs.length === 0 &&
      (manage.permitted || (await this.viewsEveryProject({ organizationId, userId })));
    const [firstProjectSlug = null] = reachesEveryProject
      ? await projects.findSharedProjectSlugs({ organizationId, limit: 1 }).catch(() => [])
      : memberSlugs;

    return this.resolver.resolveSafe({
      organizationIntent: intent,
      userLastHomePath: lastHomePath,
      setupState: {
        hasPersonalVKs: state.hasPersonalVKs,
        hasIngestionSources: state.hasIngestionSources,
        hasRecentActivity: state.hasRecentActivity,
      },
      hasApplicationTraces: state.hasApplicationTraces,
      hasOrganizationManagePermission: manage.permitted,
      isEnterprise: plan?.type === "ENTERPRISE",
      hasGovernanceUi,
      firstProjectSlug,
      planHome,
      hasCodingAgentSeat: member?.role === OrganizationUserRole.DEVELOPER,
      // An unread membership is no reason to tell someone they have no team.
      waitingRoom: member ? WAITING_FOR_TEAM_ACCESS_PATH : null,
    });
  }

  /**
   * Whether an organization-scoped custom role holding project:view opens every project to them,
   * though no team or project binding names one.
   */
  private async viewsEveryProject({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    const decision = await this.peers.permissions
      .getDecision({
        userId,
        permission: "project:view",
        scope: { tier: "organization", id: organizationId },
      })
      .catch(() => ({ permitted: false }));
    return decision.permitted;
  }

  /** The plan page for a Billing-only member (ADR-205), who reaches nothing else; else null. */
  private planHomeOf(member: { billingOnly?: boolean } | null): PersonaResolverInput["planHome"] {
    if (member?.billingOnly !== true) return null;
    return this.peers.isSaas ? "/settings/subscription" : "/settings/license";
  }
}

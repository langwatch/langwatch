import type { AuthzApi } from "@langwatch/authz-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { type OrganizationApi, OrganizationUserRole } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { PersonaHomeService } from "../../features/personal/services/persona-home.service.ts";

const freePlan: Plan = {
  planSource: "subscription",
  type: "FREE",
  name: "FREE",
  free: true,
  maxMembers: 10,
  maxMembersLite: 10,
  maxMembersDeveloper: 0,
  maxMessagesPerMonth: 1000,
  canPublish: true,
  prices: { USD: 0, EUR: 0 },
};

/** One member as `findMemberById` reads it; only the role and the Billing-only flag matter here. */
function memberRow({
  billingOnly,
  role = OrganizationUserRole.MEMBER,
}: {
  billingOnly: boolean;
  role?: OrganizationUserRole;
}) {
  const now = nowInstant();
  return {
    userId: "user_1",
    organizationId: "org_1",
    role: billingOnly ? OrganizationUserRole.EXTERNAL : role,
    createdAt: now,
    updatedAt: now,
    departmentId: null,
    disabledAt: null,
    billingOnly,
    user: {
      id: "user_1",
      name: null,
      email: null,
      emailVerified: true,
      image: null,
      pendingSsoSetup: false,
      userHashKey: null,
      twoFactorEnabled: false,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
      deactivatedAt: null,
      lastHomePath: null,
      tracesExplorerTourDismissedAt: null,
      passkeyNudgeDismissedAt: null,
      teamMemberships: [],
    },
  };
}

const quietSetup = {
  hasPersonalVKs: false,
  hasRoutingPolicies: false,
  hasIngestionSources: false,
  hasAnomalyRules: false,
  hasRecentActivity: false,
  hasApplicationTraces: false,
  governanceActive: false,
};

function service({
  memberSlugs = [],
  orgSlugs = [],
  manages = false,
  billingOnly = false,
  isSaas = true,
  role,
  unreadMember = false,
  viewsEveryProject = false,
  failing,
}: {
  /** Which project lookup fails: the organization-wide project:view check or the project list. */
  failing?: "project-view" | "project-list";
  memberSlugs?: string[];
  orgSlugs?: string[];
  manages?: boolean;
  /** An organization-wide grant carries project:view, with no team or project binding. */
  viewsEveryProject?: boolean;
  billingOnly?: boolean;
  isSaas?: boolean;
  role?: OrganizationUserRole;
  unreadMember?: boolean;
}) {
  const findSharedProjectSlugs = vi.fn(async ({ memberUserId }: { memberUserId?: string }) => {
    if (memberUserId !== undefined) return memberSlugs;
    if (failing === "project-list") throw new Error("projects could not be listed");
    return orgSlugs;
  });
  const permissions = createApiFixture<AuthzApi>({
    getDecision: async ({ permission }) => {
      if (permission === "project:view" && failing === "project-view") {
        throw new Error("decision could not be read");
      }
      return {
        permitted: permission === "project:view" ? viewsEveryProject : manages,
        organizationRole: null,
      };
    },
  });
  return {
    findSharedProjectSlugs,
    home: PersonaHomeService.create({
      setupState: { resolve: async () => quietSetup },
      projects: createApiFixture<ProjectApi>({ findSharedProjectSlugs }),
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () => freePlan,
      }),
      permissions,
      users: createApiFixture<UserApi>({ findLastHomePath: async () => null }),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      organizations: createApiFixture<OrganizationApi>({
        findPrimaryIntent: async () => null,
        findMemberById: async () => {
          if (unreadMember) throw new Error("membership could not be read");
          return memberRow({ billingOnly, role });
        },
      }),
      isSaas,
    }),
  };
}

describe("PersonaHomeService", () => {
  it("routes a member to the oldest shared project they belong to", async () => {
    const { home, findSharedProjectSlugs } = service({ memberSlugs: ["acme"] });
    const resolved = await home.resolve({ organizationId: "org_1", userId: "user_1" });
    expect(resolved.firstProjectSlug).toBe("acme");
    expect(findSharedProjectSlugs).toHaveBeenCalledOnce();
  });

  it("falls back to the organization's oldest shared project for a manager", async () => {
    const { home } = service({ orgSlugs: ["platform"], manages: true });
    const resolved = await home.resolve({ organizationId: "org_1", userId: "user_1" });
    expect(resolved.firstProjectSlug).toBe("platform");
  });

  it("offers no project to a non-manager outside every shared team", async () => {
    const { home, findSharedProjectSlugs } = service({ orgSlugs: ["platform"] });
    const resolved = await home.resolve({ organizationId: "org_1", userId: "user_1" });
    expect(resolved.firstProjectSlug).toBeNull();
    expect(findSharedProjectSlugs).toHaveBeenCalledOnce();
  });
});

describe("PersonaHomeService for a Billing-only member (ADR-205)", () => {
  const args = { organizationId: "org_1", userId: "user_1" };

  /** @scenario "The home page sends someone who only pays to the plan page" */
  it("sends a Billing-only member to the plan page as an override", async () => {
    const saas = await service({ billingOnly: true }).home.resolve(args);
    const selfHosted = await service({ billingOnly: true, isSaas: false }).home.resolve(args);
    expect(saas).toMatchObject({ destination: "/settings/subscription", isOverride: true });
    expect(selfHosted.destination).toBe("/settings/license");
  });

  it("keeps the usual home for everyone who is not Billing only", async () => {
    expect((await service({ memberSlugs: ["acme"] }).home.resolve(args)).destination).toBe("/acme");
    expect((await service({ manages: true }).home.resolve(args)).destination).toBe(
      "/onboarding/welcome",
    );
    expect((await service({}).home.resolve(args)).destination).toBe("/waiting-for-access");
  });
});

describe("PersonaHomeService deciding the waiting page", () => {
  const args = { organizationId: "org_1", userId: "user_1" };

  /** @scenario "The waiting page is decided from the member's own seat and team access" */
  it("hands the waiting page to a member with no seat, no manage and no project", async () => {
    const waiting = await service({}).home.resolve(args);
    expect(waiting).toMatchObject({ destination: "/waiting-for-access", isOverride: true });
  });

  it("reads the Developer seat from the member's organization role", async () => {
    const developer = await service({ role: OrganizationUserRole.DEVELOPER }).home.resolve(args);
    expect(developer.destination).toBe("/coding-agents");
  });

  it("offers no waiting page when the membership cannot be read", async () => {
    const unread = await service({ unreadMember: true }).home.resolve(args);
    expect(unread.destination).not.toBe("/waiting-for-access");
  });

  /** @scenario "A member who opens projects through an organization-wide grant lands on a project" */
  it("lands a member whose organization-wide grant views projects on the first one", async () => {
    const member = await service({ orgSlugs: ["platform"], viewsEveryProject: true }).home.resolve(
      args,
    );
    expect(member.firstProjectSlug).toBe("platform");
    expect(member.destination).not.toBe("/waiting-for-access");
  });

  describe("when a project lookup fails", () => {
    /** @scenario "A project lookup that fails never sends a member to the waiting page" */
    it("offers no waiting page when the organization-wide project:view check fails", async () => {
      const member = await service({ failing: "project-view" }).home.resolve(args);
      expect(member).toMatchObject({ firstProjectSlug: null, destination: "/onboarding/welcome" });
    });

    /** @scenario "A project lookup that fails never sends a member to the waiting page" */
    it("offers no waiting page when listing the organization's projects fails", async () => {
      const member = await service({
        manages: false,
        viewsEveryProject: true,
        failing: "project-list",
      }).home.resolve(args);
      expect(member).toMatchObject({ firstProjectSlug: null, destination: "/onboarding/welcome" });
    });
  });

  it("keeps a member who reaches a project on that project", async () => {
    const member = await service({ memberSlugs: ["acme"] }).home.resolve(args);
    expect(member.destination).toBe("/acme");
  });
});

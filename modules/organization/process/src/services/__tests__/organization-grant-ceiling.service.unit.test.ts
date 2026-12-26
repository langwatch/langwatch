/**
 * @vitest-environment node
 * The organization doors' pre-write ceiling: what it asks authz, and what it refuses unasked.
 * @see specs/rbac/grants-rest-api.feature
 * @see specs/licensing/billing-only-invite.feature
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { BILLING_PERMISSIONS, type AuthzApi } from "@langwatch/authz-contract";
import { describe, expect, it, vi } from "vitest";

import { OrganizationGrantCeilingService } from "../organization-grant-ceiling.service.ts";

const ORGANIZATION_ID = "org-1";

function ceiling({ missing = [] }: { missing?: string[] } = {}) {
  const findPermissionsBeyondCaller = vi.fn<AuthzApi["findPermissionsBeyondCaller"]>(
    async () => missing,
  );
  const findRolePermissions = vi.fn<AuthzApi["findRolePermissions"]>(async () => [
    { id: "role-auditor", name: "Auditor", permissions: ["traces:view", "team:manage"] },
  ]);

  return {
    findPermissionsBeyondCaller,
    findRolePermissions,
    service: OrganizationGrantCeilingService.create({
      findPermissionsBeyondCaller,
      findRolePermissions,
    }),
  };
}

describe("given a grant naming a custom role", () => {
  /** @scenario Saving a team's members with a role above the caller is refused */
  it("asks authz for exactly that role's permissions at the grant's own scope", async () => {
    const { service, findPermissionsBeyondCaller } = ceiling();

    await service.assertWithinCaller({
      organizationId: ORGANIZATION_ID,
      caller: { type: "user", id: "lead" },
      grants: [
        { role: "CUSTOM", customRoleId: "role-auditor", scopeType: "TEAM", scopeId: "team-1" },
      ],
    });

    expect(findPermissionsBeyondCaller).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      caller: { type: "user", id: "lead" },
      scope: { type: "team", id: "team-1" },
      permissions: ["traces:view", "team:manage"],
    });
  });

  /** @scenario A custom role the organization does not have is refused before anything is written */
  it("refuses a role authz does not know, rather than reading it as conferring nothing", async () => {
    const { service, findPermissionsBeyondCaller } = ceiling();

    await expect(
      service.assertWithinCaller({
        organizationId: ORGANIZATION_ID,
        caller: { type: "user", id: "lead" },
        grants: [
          { role: "CUSTOM", customRoleId: "role-gone", scopeType: "TEAM", scopeId: "team-1" },
        ],
      }),
    ).rejects.toMatchObject({ code: "custom_role_not_assignable" });
    expect(findPermissionsBeyondCaller).not.toHaveBeenCalled();
  });
});

describe("given a role that looks inside personal projects", () => {
  const looksInside = {
    role: "CUSTOM",
    customRoleId: "role-overseer",
    scopeType: "ORGANIZATION",
    scopeId: ORGANIZATION_ID,
  } as const;
  const caller = { type: "user", id: "admin" } as const;

  /** @scenario PP28e The right goes to a person, on the whole organisation */
  it("tells who gives it to a group that only a person can have it", async () => {
    const { service, findRolePermissions, findPermissionsBeyondCaller } = ceiling({
      missing: ["personalProjects:view"],
    });
    findRolePermissions.mockResolvedValue([
      { id: "role-overseer", name: "Overseer", permissions: ["personalProjects:view"] },
    ]);
    const asked = { organizationId: ORGANIZATION_ID, caller, grants: [looksInside] };

    await expect(service.assertWithinCaller({ ...asked, isForGroup: true })).rejects.toMatchObject({
      code: "personal_project_right_people_only",
    });
    expect(findPermissionsBeyondCaller).not.toHaveBeenCalled();
    await expect(service.assertWithinCaller(asked)).rejects.toMatchObject({
      code: "grant_exceeds_caller_permissions",
    });
  });
});

describe("given a grant write nobody answers for", () => {
  /** @scenario A grant write nobody answers for is refused */
  it("refuses every conferred permission without asking authz", async () => {
    const { service, findPermissionsBeyondCaller } = ceiling();

    await expect(
      service.assertWithinCaller({
        organizationId: ORGANIZATION_ID,
        caller: { type: "anonymous" },
        grants: [
          { role: "CUSTOM", customRoleId: "role-auditor", scopeType: "TEAM", scopeId: "team-1" },
        ],
      }),
    ).rejects.toMatchObject({
      code: "grant_exceeds_caller_permissions",
      meta: { missingPermissions: ["traces:view", "team:manage"] },
    });
    expect(findPermissionsBeyondCaller).not.toHaveBeenCalled();
  });
});

describe("given a Billing-only invite's grant", () => {
  const billingGrant = {
    role: "VIEWER",
    scopeType: "ORGANIZATION",
    scopeId: ORGANIZATION_ID,
    billing: true,
  } as const;

  it("asks for the Billing bag at the organization, for the person sending it", async () => {
    const { service, findPermissionsBeyondCaller } = ceiling();

    await service.assertWithinCaller({
      organizationId: ORGANIZATION_ID,
      caller: { type: "user", id: "admin" },
      grants: [billingGrant],
    });

    expect(findPermissionsBeyondCaller).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      caller: { type: "user", id: "admin" },
      scope: { type: "organization", id: ORGANIZATION_ID },
      permissions: [...BILLING_PERMISSIONS],
    });
  });

  it("refuses an inviter who does not hold the Billing bag", async () => {
    const { service } = ceiling({ missing: ["subscription:manage"] });

    await expect(
      service.assertWithinCaller({
        organizationId: ORGANIZATION_ID,
        caller: { type: "user", id: "member" },
        grants: [billingGrant],
      }),
    ).rejects.toMatchObject({ code: "grant_exceeds_caller_permissions" });
  });
});

import { PermissionDeniedError } from "@langwatch/authorization";
import { describe, expect, it, vi } from "vitest";

import { StubAuthzListingRepository } from "../repositories/__tests__/support/authz-listing.stub.ts";
import { StubAuthzManagedGrantRepository } from "../repositories/__tests__/support/authz-managed-grant.stub.ts";
import { makeReader } from "../repositories/__tests__/support/authz-read.stub.ts";
import { MemoryAuthzOrganizationPolicyRepository } from "../repositories/memory/memory.authz-organization-policy.repository.ts";
import { AuthzService } from "../services/authz.service.ts";

const ORG = "org-1";
const TEAM = "team-1";
const PROJECT = "project-1";

function makeService({ listing = new StubAuthzListingRepository(), reader = makeReader() } = {}) {
  return {
    listing,
    service: AuthzService.create({
      policies: MemoryAuthzOrganizationPolicyRepository.create(),
      // These suites exercise the engine path, which is what the absent
      // gate used to default to.
      isOnEngine: async () => true,
      repository: reader,
      listing,
      bindings: new StubAuthzManagedGrantRepository(),
    }),
  };
}

describe("AuthzService portable facade", () => {
  /** @scenario "Authorization witnesses can only be minted by the service" */
  /** @scenario "A declared check and an imperative check decide through the same service" */
  /** @scenario "A passing imperative check returns a proof, not a boolean" */
  it("routes declared and imperative checks through the same decision engine", async () => {
    const { service } = makeService({
      reader: makeReader({
        findOrganizationMembership: vi.fn().mockResolvedValue({ role: "ADMIN", disabled: false }),
      }),
    });

    await expect(
      service.getDecision({
        userId: "admin-1",
        permission: "organization:view",
        scope: { tier: "organization", id: ORG },
      }),
    ).resolves.toEqual({ permitted: true, organizationRole: "ADMIN" });

    const witness = await service.authorizePermission({
      userId: "admin-1",
      permission: "organization:view",
      organizationId: ORG,
    });
    expect(witness).toMatchObject({
      permission: "organization:view",
      scope: { tier: "organization", id: ORG },
    });
  });

  /** @scenario "An imperative denial throws before the caller can continue" */
  it("throws the portable denial when authorization fails", async () => {
    const { service } = makeService();

    await expect(
      service.authorize({
        principal: { type: "user", id: "user-1" },
        permission: "organization:manage",
        scope: { type: "organization", id: ORG },
      }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it("preserves a membership-disabled denial through the compatibility decision", async () => {
    const { service } = makeService({
      reader: makeReader({
        findOrganizationMembership: vi.fn().mockResolvedValue({ role: "MEMBER", disabled: true }),
      }),
    });

    await expect(
      service.getDecision({
        userId: "member-1",
        permission: "organization:view",
        scope: { tier: "organization", id: ORG },
      }),
    ).resolves.toEqual({
      permitted: false,
      organizationRole: null,
      denialReason: "membership-disabled",
    });
  });

  it("keeps the primary denial reason when none of a declared permission set allows", async () => {
    const { service } = makeService({
      reader: makeReader({
        findProjectLineage: vi.fn().mockResolvedValue({
          teamId: TEAM,
          organizationId: ORG,
          isPersonal: false,
        }),
        findOrganizationMembership: vi.fn().mockResolvedValue({ role: "MEMBER", disabled: true }),
      }),
    });

    await expect(
      service.getProjectAnyDecision({
        userId: "member-1",
        projectId: PROJECT,
        permissions: ["traces:view", "datasets:view"],
      }),
    ).resolves.toEqual({
      permitted: false,
      organizationRole: null,
      denialReason: "membership-disabled",
    });
  });

  it("fences project API-key checks to the resolved organization", async () => {
    const { service } = makeService({
      reader: makeReader({
        findProjectLineage: vi.fn().mockResolvedValue({
          teamId: TEAM,
          organizationId: ORG,
          isPersonal: false,
        }),
        findApiKeyOwner: vi.fn().mockResolvedValue({ userId: null }),
        findApiKeyBindings: vi.fn().mockResolvedValue([
          {
            roleKey: "admin",
            scopeType: "PROJECT",
            scopeId: PROJECT,
            viaGroupId: null,
          },
        ]),
      }),
    });

    await expect(
      service.getApiKeyProjectDecision({
        apiKeyId: "key-1",
        userId: null,
        organizationId: "another-org",
        projectId: PROJECT,
        permission: "datasets:manage",
      }),
    ).resolves.toEqual({ outcome: "project_not_found" });

    await expect(
      service.getApiKeyProjectDecision({
        apiKeyId: "key-1",
        userId: null,
        organizationId: ORG,
        projectId: PROJECT,
        permission: "datasets:manage",
      }),
    ).resolves.toEqual({
      outcome: "allowed",
      scope: { projectId: PROJECT, teamId: TEAM, organizationId: ORG },
    });
  });

  it("keeps access-list persistence behind the service", async () => {
    const { service, listing } = makeService();

    await expect(service.listOrganizationBindings({ organizationId: ORG })).resolves.toEqual([]);
    expect(listing.findOrganizationBindings).toHaveBeenCalledWith({
      organizationId: ORG,
    });
  });

  /** @scenario "The role settings list and other callers share the same listing" */
  it("shares one next listing between the managed list and the plain one", async () => {
    const { service, listing } = makeService();

    await Promise.all([
      service.listOrganizationBindings({ organizationId: ORG }),
      service.listManagedBindingsForOrganization({ organizationId: ORG }),
      service.listOrganizationBindings({ organizationId: ORG }),
      service.listManagedBindingsForOrganization({ organizationId: ORG }),
    ]);

    expect(listing.findOrganizationBindings).toHaveBeenCalledTimes(2);
  });
});

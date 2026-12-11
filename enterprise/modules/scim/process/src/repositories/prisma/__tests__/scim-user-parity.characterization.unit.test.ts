// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import {
  SCIM_ENTERPRISE_USER_SCHEMA,
  type ScimCreateUserRequest,
} from "@langwatch/enterprise-scim-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { UserProfile } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GrantsFake, listedGrant } from "../../../__tests__/support/grants-fake.ts";
import { HeldConnectionsFake } from "../../../__tests__/support/held-connections-fake.ts";
import {
  MembersFake,
  OrganizationAdministrationFake,
} from "../../../__tests__/support/organization-administration-fake.ts";
import { scimRepositoryFixture as repository } from "../../../__tests__/support/scim-repository-fixture.ts";
import { QuietScimSyncLifecycle } from "../../../services/__tests__/support/quiet-scim-sync-lifecycle.ts";
import type { ScimUserProvisioning } from "../../../services/scim-provisioning.service.ts";
import { ScimService } from "../../../services/scim.service.ts";
import type { ScimRepository } from "../../scim.repository.ts";

/** Every seat free, so these tests admit full members (seat-limit-at-provisioning.feature). */
const openSeats = {
  countMemberSeats: async () => ({ fullMembers: 0, liteMembers: 0, developers: 0 }),
  findLiveHoldUserIds: async () => [],
  withSeatLock: <T>({
    work,
  }: {
    work: (lease: { assertHeld(): Promise<void> }) => Promise<T>;
  }): Promise<T> => work({ assertHeld: async () => {} }),
};

const now = new Date("2026-08-25T12:00:00.000Z");

function user(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "user-1",
    name: "Alice Smith",
    email: "alice@acme.com",
    emailVerified: false,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date("2024-01-01T00:00:00Z"),
    updatedAt: new Date("2024-01-02T00:00:00Z"),
    lastLoginAt: null,
    deactivatedAt: null,
    ...overrides,
  };
}

class EnterpriseEntitlements implements Pick<EntitlementApi, "getActivePlan"> {
  async getActivePlan() {
    return {
      planSource: "free" as const,
      type: "ENTERPRISE",
      name: "Enterprise",
      free: false,
      maxMembers: 1,
      maxMembersLite: 1,
      maxMembersDeveloper: 0,
      maxMessagesPerMonth: 1,
      canPublish: true,
      prices: { USD: 0, EUR: 0 },
    };
  }
}

function harness(
  options: {
    repository?: ScimRepository;
    existingUser?: UserProfile | null;
    membership?: unknown;
    currentUser?: UserProfile | null;
    /** The offboarding path under test. Defaults to the legacy one. */
    provenOffboarding?: boolean;
  } = {},
) {
  const repo = options.repository ?? repository();
  const members = new MembersFake();
  let currentUser = options.currentUser ?? user();
  const users = {
    findByEmail: vi.fn(async () => options.existingUser ?? null),
    findById: vi.fn(async () => currentUser),
    create: vi.fn(async () => currentUser),
  } satisfies ScimUserProvisioning;
  const costCenterFacts = {
    recordCostCenterChanged: vi.fn(async () => undefined),
  };
  const writer = new GrantsFake();
  // Main's behaviour, which still holds where the organization proved the address's domain.
  const connections = HeldConnectionsFake.of();
  connections.hold({ connectionId: "okta", verifiedDomains: ["acme.com"] });
  const service = ScimService.create({
    members,
    connections,
    prisma: repo,
    writer,
    users,
    costCenterFacts,
    organization: new OrganizationAdministrationFake(),
    entitlements: new EnterpriseEntitlements(),
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: options.provenOffboarding ?? false,
    tokenPepper: "scim-test-pepper",
    seats: openSeats,
  });
  if (options.membership !== void 0) {
    vi.mocked(repo.findMembership).mockResolvedValue(options.membership as never);
  }
  return { repo, users, costCenterFacts, writer, service, members };
}

describe("SCIM user parity", () => {
  beforeEach(() => vi.clearAllMocks());

  it("maps an active user to SCIM with split names and metadata", () => {
    const { service } = harness();

    expect(service.toScimUser(user())).toEqual({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: "user-1",
      userName: "alice@acme.com",
      name: { givenName: "Alice", familyName: "Smith" },
      emails: [{ primary: true, value: "alice@acme.com", type: "work" }],
      active: true,
      meta: {
        resourceType: "User",
        created: "2024-01-01T00:00:00.000Z",
        lastModified: "2024-01-02T00:00:00.000Z",
      },
    });
  });

  it("maps a deactivated user as inactive", () => {
    const { service } = harness();

    expect(service.toScimUser(user({ deactivatedAt: now })).active).toBe(false);
  });

  it("maps a single-name user without inventing a family name", () => {
    const { service } = harness();

    expect(service.toScimUser(user({ name: "Alice" })).name).toEqual({
      givenName: "Alice",
      familyName: "",
    });
  });

  it("creates a user and its organization membership", async () => {
    const created = user();
    const { repo, users, service } = harness({ currentUser: created });
    vi.mocked(users.findByEmail).mockResolvedValue(null);
    vi.mocked(users.create).mockResolvedValue(created);

    await expect(
      service.createUser({
        organizationId: "org-1",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
          name: { givenName: "Alice", familyName: "Smith" },
        },
      }),
    ).resolves.toMatchObject({ id: "user-1", userName: "alice@acme.com" });
    // acme.com is a verified domain here, so the directory confirms the address (ADR-220 d6).
    expect(users.create).toHaveBeenCalledWith({
      name: "Alice Smith",
      email: "alice@acme.com",
      addressConfirmed: true,
      actor: { type: "system", id: "system:scim" },
    });
    expect(repo.addMembership).toHaveBeenCalledWith({
      userId: "user-1",
      organizationId: "org-1",
      role: "MEMBER",
      pending: false,
    });
  });

  it("rejects a user already belonging to the organization with 409", async () => {
    const { service } = harness({
      existingUser: user(),
      membership: { userId: "user-1" },
    });

    await expect(
      service.createUser({
        organizationId: "org-1",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
        },
      }),
    ).rejects.toMatchObject({ response: { status: "409" } });
  });

  /** @scenario "A directory adopts a member who already had an account" */
  it("adds an existing user to a different organization", async () => {
    const existing = user();
    const { repo, service } = harness({ existingUser: existing, membership: null });

    await expect(
      service.createUser({
        organizationId: "org-2",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
        },
      }),
    ).resolves.toMatchObject({ id: "user-1" });
    expect(repo.addMembership).toHaveBeenCalledWith({
      userId: "user-1",
      organizationId: "org-2",
      role: "MEMBER",
      pending: false,
    });
  });

  it("repairs the grant when membership creation loses a uniqueness race", async () => {
    const addMembership = vi.fn(async () => {
      throw Object.assign(new Error("P2002"), { code: "P2002" });
    });
    const repo = repository({ addMembership });
    const { writer, service } = harness({
      repository: repo,
      existingUser: user(),
      membership: null,
    });

    await expect(
      service.createUser({
        organizationId: "org-1",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
        },
      }),
    ).resolves.toMatchObject({ id: "user-1" });
    expect(writer.attachBindings).toHaveBeenCalledOnce();
  });

  it("reconciles only the SCIM organization-membership grant slice", async () => {
    const { writer, service } = harness({
      existingUser: user(),
      membership: null,
    });
    writer.listUserBindings.mockResolvedValue([
      listedGrant({
        id: "org-member",
        organizationId: "org-1",
        userId: "user-1",
        groupId: null,
        apiKeyId: null,
        scopeType: "ORGANIZATION",
        scopeId: "org-1",
        role: "MEMBER",
        customRoleId: null,
      }),
    ]);

    await service.createUser({
      organizationId: "org-1",
      request: {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: "alice@acme.com",
      },
    });

    expect(writer.listUserBindings).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "user-1",
    });
    expect(writer.listGroupBindings).not.toHaveBeenCalled();
    expect(writer.revokeBindings).not.toHaveBeenCalled();
  });

  it("returns a member and rejects a user outside the organization", async () => {
    const member = user();
    const found = harness({ membership: { user: member } });
    await expect(
      found.service.getUser({ id: "user-1", organizationId: "org-1" }),
    ).resolves.toMatchObject({
      id: "user-1",
    });

    const missing = harness({ membership: null });
    await expect(
      missing.service.getUser({ id: "user-1", organizationId: "org-1" }),
    ).rejects.toMatchObject({ response: { status: "404" } });
  });

  it("lists members and passes an exact userName filter to persistence", async () => {
    const repo = repository({
      findOrganizationUsers: vi.fn(async () => ({
        rows: [{ user: user(), resource: null }],
        total: 1,
      })),
    });
    const { service } = harness({ repository: repo });

    await expect(
      service.listUsers({
        organizationId: "org-1",
        filter: 'userName eq "alice@acme.com"',
      }),
    ).resolves.toMatchObject({
      totalResults: 1,
      Resources: [{ userName: "alice@acme.com" }],
    });
    expect(repo.findOrganizationUsers).toHaveBeenCalledWith({
      organizationId: "org-1",
      userName: "alice@acme.com",
      startIndex: 1,
      count: 100,
    });
  });

  /** @scenario "With the flag off the previous write path answers exactly as before" */
  it("deactivates and removes a member on delete, sweeping visible grants", async () => {
    const repo = repository({
      findMembership: vi.fn(async () => ({
        userId: "user-1",
        organizationId: "org-1",
        user: user(),
      })),
    });
    const { repo: usedRepo, users, writer, service, members } = harness({ repository: repo });
    writer.listUserBindings.mockResolvedValue([
      listedGrant({
        id: "grant-1",
        organizationId: "org-1",
        userId: "user-1",
        groupId: null,
        apiKeyId: null,
        scopeType: "ORGANIZATION",
        scopeId: "org-1",
        role: "MEMBER",
        customRoleId: null,
      }),
    ]);

    await expect(
      service.deleteUser({ id: "user-1", organizationId: "org-1" }),
    ).resolves.toBeUndefined();
    expect(writer.offboardMember).toHaveBeenCalledWith(
      expect.objectContaining({ revokedGrantIds: ["grant-1"], organizationId: "org-1" }),
    );
    expect(members.deleteMember).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1" },
      null,
    );
    expect(usedRepo.markUserResourceDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-1", userId: "user-1" }),
    );
    expect(users.findById).toHaveBeenCalledWith({ id: "user-1" });
  });

  describe("when proven offboarding is switched on", () => {
    // Every other case here runs the legacy path, so until now the flag's
    // enabled branch — the one a rollout turns on — had no cover at all.
    /** @scenario "Deprovisioned user's org membership and role bindings are cleaned up" */
    it("removes access through the grants offboard rather than the legacy writer", async () => {
      const { writer, service, members } = harness({
        membership: { userId: "user-1", organizationId: "org-1", role: "MEMBER" },
        provenOffboarding: true,
      });

      await expect(
        service.deleteUser({ id: "user-1", organizationId: "org-1" }),
      ).resolves.toBeUndefined();

      expect(writer.offboard).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1", organizationId: "org-1" }),
      );
      expect(writer.offboardMember).not.toHaveBeenCalled();
      expect(members.deleteMember).not.toHaveBeenCalled();
    });

    /** @scenario "Group access replaces the membership grant an older push minted" */
    it("retires the membership grant an older push minted rather than restating it", async () => {
      const { writer, service } = harness({
        existingUser: user(),
        membership: null,
        provenOffboarding: true,
      });

      await service.createUser({
        organizationId: "org-1",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
        },
      });

      expect(writer.retireDirectoryGrants).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          userIds: ["user-1"],
          reason: "directory access is supplied by group membership",
        }),
      );
      expect(writer.attachBindings).not.toHaveBeenCalled();
    });

    it("still tombstones the directory resource, which both paths owe", async () => {
      const { repo, service } = harness({
        membership: { userId: "user-1", organizationId: "org-1", role: "MEMBER" },
        provenOffboarding: true,
      });

      await service.deleteUser({ id: "user-1", organizationId: "org-1" });

      expect(repo.markUserResourceDeleted).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org-1", userId: "user-1" }),
      );
    });

    /** @scenario "Marking somebody inactive is a deprovision, not a flag" */
    it("routes a push of active false through the same proof before deactivating", async () => {
      const { writer, repo, service } = harness({
        membership: { user: user() },
        currentUser: user({ deactivatedAt: null }),
        provenOffboarding: true,
      });

      await service.replaceUser({
        id: "user-1",
        organizationId: "org-1",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
          name: { givenName: "Alice", familyName: "Smith" },
          active: false,
        },
      });

      expect(writer.offboard).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1", organizationId: "org-1" }),
      );
      expect(repo.saveUserResource).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1", active: false }),
      );
    });

    it("refuses a user outside the organization before removing anything", async () => {
      const { writer, repo, service } = harness({ membership: null, provenOffboarding: true });

      await expect(
        service.deleteUser({ id: "user-1", organizationId: "org-1" }),
      ).rejects.toMatchObject({ response: { status: "404" } });
      expect(writer.offboard).not.toHaveBeenCalled();
      expect(repo.markUserResourceDeleted).not.toHaveBeenCalled();
    });
  });

  it("rejects deleting a user outside the organization", async () => {
    const { service } = harness({ membership: null });

    await expect(
      service.deleteUser({ id: "user-1", organizationId: "org-1" }),
    ).rejects.toMatchObject({
      response: { status: "404" },
    });
  });

  /** @scenario A leaver loses their access however membership is being written */
  it("revokes a leaver's grants on the previous write path and removes their membership", async () => {
    const { writer, service, members } = harness({ membership: { user: user() } });
    writer.listUserBindings.mockResolvedValue([
      listedGrant({
        id: "grant-1",
        organizationId: "org-1",
        userId: "user-1",
        groupId: null,
        apiKeyId: null,
        scopeType: "ORGANIZATION",
        scopeId: "org-1",
        role: "MEMBER",
        customRoleId: null,
      }),
    ]);

    await expect(
      service.updateUser({
        id: "user-1",
        organizationId: "org-1",
        patchRequest: {
          schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
          Operations: [{ op: "replace", path: "active", value: false }],
        },
      }),
    ).resolves.toMatchObject({ active: false });

    expect(writer.offboardMember).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        userId: "user-1",
        revokedGrantIds: ["grant-1"],
      }),
    );
    expect(members.deleteMember).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1" },
      null,
    );
  });

  it("deactivates a user through an active=false PATCH", async () => {
    const { service, members } = harness({
      membership: { user: user() },
      currentUser: user({ deactivatedAt: now }),
    });

    await expect(
      service.updateUser({
        id: "user-1",
        organizationId: "org-1",
        patchRequest: {
          schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
          Operations: [{ op: "replace", path: "active", value: false }],
        },
      }),
    ).resolves.toMatchObject({ active: false });
    // A leaver's membership goes with their access (scim-connection-sync.feature).
    expect(members.deleteMember).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1" },
      null,
    );
  });

  it("deactivates a user through a full replace", async () => {
    const { service, members } = harness({ membership: { user: user() } });

    await expect(
      service.replaceUser({
        id: "user-1",
        organizationId: "org-1",
        request: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: "alice@acme.com",
          name: { givenName: "Alice", familyName: "Smith" },
          active: false,
        },
      }),
    ).resolves.toMatchObject({ active: false });
    // A leaver's membership goes with their access (scim-connection-sync.feature).
    expect(members.deleteMember).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1" },
      null,
    );
  });

  /**
   * The address a directory pushes is the organization's own name for
   * somebody, so neither a PUT nor a PATCH of `userName` reaches the account
   * behind it — and nothing a session was established against moves.
   */
  it("renames the directory resource on a PUT and a PATCH without touching the account", async () => {
    for (const rename of [
      (service: ScimService) =>
        service.replaceUser({
          id: "user-1",
          organizationId: "org-1",
          request: {
            schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
            userName: "new@acme.com",
          },
        }),
      (service: ScimService) =>
        service.updateUser({
          id: "user-1",
          organizationId: "org-1",
          patchRequest: {
            schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
            Operations: [{ op: "replace", value: { userName: "new@acme.com" } }],
          },
        }),
    ]) {
      const { repo, users, service } = harness({ membership: { user: user() } });

      await expect(rename(service)).resolves.toMatchObject({ userName: "new@acme.com" });

      expect(repo.saveUserResource).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          userId: "user-1",
          userName: "new@acme.com",
        }),
      );
      expect(Object.keys(users)).toEqual(["findByEmail", "findById", "create"]);
    }
  });
});

describe("SCIM enterprise cost-center parity", () => {
  const request = (costCenter: string | null | undefined): ScimCreateUserRequest => ({
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
    userName: "alice@acme.com",
    name: { givenName: "Alice", familyName: "Smith" },
    ...(costCenter === undefined ? {} : { [SCIM_ENTERPRISE_USER_SCHEMA]: { costCenter } }),
  });

  /** @scenario "A pushed cost center is recorded trimmed for governance to assign" */
  it("records the named cost center on create, for governance to assign", async () => {
    const { costCenterFacts, service } = harness({ currentUser: user() });
    await service.createUser({
      organizationId: "org-1",
      request: request("  Engineering "),
    });
    expect(costCenterFacts.recordCostCenterChanged).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "user-1",
      costCenter: "Engineering",
    });
  });

  /** @scenario "A push that names no cost center records nothing" */
  it("records nothing when the request names no cost center", async () => {
    const { costCenterFacts, service } = harness({ currentUser: user() });
    await service.createUser({ organizationId: "org-1", request: request(undefined) });
    expect(costCenterFacts.recordCostCenterChanged).not.toHaveBeenCalled();
  });

  it("records the new cost center when a PATCH changes costCenter", async () => {
    const { costCenterFacts, service } = harness({ membership: { user: user() } });
    await service.updateUser({
      id: "user-1",
      organizationId: "org-1",
      patchRequest: {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [
          {
            op: "replace",
            path: `${SCIM_ENTERPRISE_USER_SCHEMA}:costCenter`,
            value: "Marketing",
          },
        ],
      },
    });
    expect(costCenterFacts.recordCostCenterChanged).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "user-1",
      costCenter: "Marketing",
    });
  });

  /** @scenario "A removed cost center is recorded as cleared" */
  it("records a cleared cost center when costCenter is removed", async () => {
    const { costCenterFacts, service } = harness({ membership: { user: user() } });
    await service.updateUser({
      id: "user-1",
      organizationId: "org-1",
      patchRequest: {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "remove", path: `${SCIM_ENTERPRISE_USER_SCHEMA}:costCenter` }],
      },
    });
    expect(costCenterFacts.recordCostCenterChanged).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "user-1",
      costCenter: null,
    });
  });
});

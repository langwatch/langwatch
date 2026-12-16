// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A key never braids (ADR-201 §2), so a SCIM token a key minted never hands braids:manage on
 * by adding someone to a mapped group, while a token a person minted still does.
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { GrantsFake, listedGrant } from "../../__tests__/support/grants-fake.ts";
import { HeldConnectionsFake } from "../../__tests__/support/held-connections-fake.ts";
import {
  MembersFake,
  OrganizationAdministrationFake,
} from "../../__tests__/support/organization-administration-fake.ts";
import { scimRepositoryFixture } from "../../__tests__/support/scim-repository-fixture.ts";
import { MemoryScimRepository } from "../../repositories/memory/memory.scim.repository.ts";
import type { ScimGroupRecord, ScimRepository } from "../../repositories/scim.repository.ts";
import type { ScimUserProvisioning } from "../scim-provisioning.service.ts";
import { ScimService } from "../scim.service.ts";
import { QuietScimSyncLifecycle } from "./support/quiet-scim-sync-lifecycle.ts";

const ORGANIZATION = "org-1";
const GROUP = "group-admins";
const REFUSED = {
  code: "grant_exceeds_caller_permissions",
  meta: { missingPermissions: ["braids:manage"] },
};

const openSeats = {
  countMemberSeats: async () => ({ fullMembers: 0, liteMembers: 0, developers: 0 }),
  findLiveHoldUserIds: async () => [],
  withSeatLock: <T>({
    work,
  }: {
    work: (lease: { assertHeld(): Promise<void> }) => Promise<T>;
  }): Promise<T> => work({ assertHeld: async () => {} }),
};

const enterprise = createApiFixture<Pick<EntitlementApi, "getActivePlan">>({
  getActivePlan: async () => ({
    planSource: "free" as const,
    type: "ENTERPRISE",
    name: "Enterprise",
    free: false,
    maxMembers: 10,
    maxMembersLite: 10,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 1,
    canPublish: false,
    prices: { USD: 0, EUR: 0 },
  }),
});

const adminsGroup: ScimGroupRecord = {
  id: GROUP,
  organizationId: ORGANIZATION,
  name: "Admins",
  slug: "admins",
  scimSource: "scim",
  externalId: null,
  connectionId: null,
  createdAt: fromDate(new Date("2026-01-01T00:00:00Z")),
  updatedAt: fromDate(new Date("2026-01-01T00:00:00Z")),
};

function service({ repository, grants }: { repository: ScimRepository; grants: GrantsFake }) {
  return ScimService.create({
    members: new MembersFake(),
    connections: HeldConnectionsFake.of(),
    prisma: repository,
    writer: grants,
    users: createApiFixture<ScimUserProvisioning>({}),
    costCenterFacts: { recordCostCenterChanged: vi.fn(async () => undefined) },
    organization: new OrganizationAdministrationFake(),
    entitlements: enterprise,
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: false,
    tokenPepper: "scim-test-pepper",
    seats: openSeats,
  });
}

/** A group mapped to one role at organization scope, pushed to by a token of this minter. */
function setup({
  mintedByApiKeyId,
  role = "ADMIN",
  customPermissions = [],
}: {
  mintedByApiKeyId: string | null;
  role?: "ADMIN" | "MEMBER" | "CUSTOM";
  customPermissions?: string[];
}) {
  const addGroupMember = vi.fn<ScimRepository["addGroupMember"]>(async () => undefined);
  const findTokenMinter = vi.fn<ScimRepository["findTokenMinter"]>(async () => ({
    apiKeyId: mintedByApiKeyId,
  }));
  const repository = scimRepositoryFixture({
    findGroup: vi.fn(async () => adminsGroup),
    findTokenMinter,
    addGroupMember,
  });
  const grants = new GrantsFake();
  grants.listGroupBindings.mockResolvedValue([adminBinding(role)]);
  grants.findRolePermissions.mockResolvedValue([
    { id: "role-braider", name: "Braider", permissions: customPermissions },
  ]);
  return { addGroupMember, findTokenMinter, grants, scim: service({ repository, grants }) };
}

/** The group's one binding at organization scope, ADMIN unless a role is named. */
function adminBinding(role: "ADMIN" | "MEMBER" | "CUSTOM" = "ADMIN") {
  return listedGrant({
    id: "binding-1",
    organizationId: ORGANIZATION,
    userId: null,
    groupId: GROUP,
    apiKeyId: null,
    scopeType: "ORGANIZATION",
    scopeId: ORGANIZATION,
    role,
    customRoleId: role === "CUSTOM" ? "role-braider" : null,
  });
}

function replaceWithAlice(scim: ScimService) {
  return scim.replaceGroup({
    organizationId: ORGANIZATION,
    externalScimId: GROUP,
    connectionId: null,
    tokenId: "token-1",
    request: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      displayName: "Admins",
      members: [{ value: "alice" }],
    },
  });
}

function addAlice(scim: ScimService) {
  return scim.updateGroup({
    organizationId: ORGANIZATION,
    externalScimId: GROUP,
    connectionId: null,
    tokenId: "token-1",
    patchRequest: {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "add", path: "members", value: [{ value: "alice" }] }],
    },
  });
}

describe("a SCIM token's ceiling on group membership", () => {
  describe("when a token an API key minted adds someone to a group mapped to ADMIN", () => {
    /** @scenario "A token an API key minted cannot hand braids:manage on through a group" */
    it("refuses with grant_exceeds_caller_permissions and writes no membership", async () => {
      const { addGroupMember, scim } = setup({ mintedByApiKeyId: "key-1" });

      await expect(addAlice(scim)).rejects.toMatchObject(REFUSED);
      expect(addGroupMember).not.toHaveBeenCalled();
    });

    /** @scenario "A token an API key minted cannot hand braids:manage on through a group" */
    it("refuses a whole-group replace that adds them too", async () => {
      const { addGroupMember, scim } = setup({ mintedByApiKeyId: "key-1" });

      const refusal = scim
        .replaceGroup({
          organizationId: ORGANIZATION,
          externalScimId: GROUP,
          connectionId: null,
          tokenId: "token-1",
          request: {
            schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
            displayName: "Admins",
            members: [{ value: "alice" }],
          },
        })
        .catch((error: unknown) => error);

      expect(await refusal).toMatchObject(REFUSED);
      expect(addGroupMember).not.toHaveBeenCalled();
    });

    /** @scenario "A token an API key minted cannot hand braids:manage on through a group" */
    it("refuses a group whose custom role lists braids:manage", async () => {
      const { addGroupMember, scim } = setup({
        mintedByApiKeyId: "key-1",
        role: "CUSTOM",
        customPermissions: ["braids:manage", "project:view"],
      });

      await expect(addAlice(scim)).rejects.toMatchObject(REFUSED);
      expect(addGroupMember).not.toHaveBeenCalled();
    });
  });

  describe("when the group confers nothing the key lacked", () => {
    /** @scenario "A token an API key minted still fills a group that does not braid" */
    it("adds the member", async () => {
      const { addGroupMember, scim } = setup({ mintedByApiKeyId: "key-1", role: "MEMBER" });

      await addAlice(scim);

      expect(addGroupMember).toHaveBeenCalledWith({
        groupId: GROUP,
        organizationId: ORGANIZATION,
        userId: "alice",
      });
    });
  });

  describe("when the person is already in the ADMIN group and a removal lands mid-write", () => {
    /** Alice is in the group at the ceiling's read, then gone before the write. */
    function raced() {
      const repository = MemoryScimRepository.create();
      repository.memberships.push({
        organizationId: ORGANIZATION,
        userId: "alice",
        role: "MEMBER",
      });
      repository.groups.push(adminsGroup);
      repository.groupMembers.push({ groupId: GROUP, userId: "alice" });
      vi.spyOn(repository, "findTokenMinter").mockResolvedValue({ apiKeyId: "key-1" });
      const grants = new GrantsFake();
      grants.listGroupBindings.mockImplementation(async () => {
        void repository.removeGroupMembers({ groupId: GROUP, userIds: ["alice"] });
        return [adminBinding()];
      });
      return { repository, scim: service({ repository, grants }) };
    }

    /** @scenario "A token an API key minted never re-adds someone removed while its write was in flight" */
    it("a PATCH restating them writes no membership", async () => {
      const { repository, scim } = raced();

      await addAlice(scim);

      expect(await repository.findGroupMemberIds({ groupId: GROUP })).toEqual([]);
    });

    /** @scenario "A token an API key minted never re-adds someone removed while its write was in flight" */
    it("a PUT restating them writes no membership", async () => {
      const { repository, scim } = raced();

      await replaceWithAlice(scim);

      expect(await repository.findGroupMemberIds({ groupId: GROUP })).toEqual([]);
    });
  });

  describe("when the group's only ADMIN binding has ended", () => {
    function ended() {
      const { addGroupMember, grants, scim } = setup({ mintedByApiKeyId: "key-1" });
      grants.listGroupBindings.mockResolvedValue([
        { ...adminBinding(), expiresAt: new Date(Date.now() - 60_000) },
      ]);
      return { addGroupMember, scim };
    }

    /** @scenario "An ended group binding does not count against a key-minted token's ceiling" */
    it("a PATCH adds the member", async () => {
      const { addGroupMember, scim } = ended();

      await addAlice(scim);

      expect(addGroupMember).toHaveBeenCalledWith(expect.objectContaining({ userId: "alice" }));
    });

    /** @scenario "An ended group binding does not count against a key-minted token's ceiling" */
    it("a PUT adds the member", async () => {
      const { addGroupMember, scim } = ended();

      await replaceWithAlice(scim);

      expect(addGroupMember).toHaveBeenCalledWith(expect.objectContaining({ userId: "alice" }));
    });
  });

  describe("when the token's row is gone by the time the write asks who minted it", () => {
    /** @scenario "A token whose row is gone mid-request writes no group membership" */
    it("refuses the PATCH with a SCIM 401 and writes no membership", async () => {
      const { addGroupMember, findTokenMinter, scim } = setup({ mintedByApiKeyId: null });
      findTokenMinter.mockResolvedValue(null);

      await expect(addAlice(scim)).rejects.toMatchObject({
        code: "scim_protocol_refusal",
        meta: { scimStatus: "401" },
      });
      expect(addGroupMember).not.toHaveBeenCalled();
    });

    /** @scenario "A token whose row is gone mid-request writes no group membership" */
    it("refuses the PUT with a SCIM 401 and writes no membership", async () => {
      const { addGroupMember, findTokenMinter, scim } = setup({ mintedByApiKeyId: null });
      findTokenMinter.mockResolvedValue(null);

      await expect(replaceWithAlice(scim)).rejects.toMatchObject({
        code: "scim_protocol_refusal",
        meta: { scimStatus: "401" },
      });
      expect(addGroupMember).not.toHaveBeenCalled();
    });
  });

  describe("when a person minted the token", () => {
    /** @scenario "A token a person minted still adds members to a group mapped to ADMIN" */
    it("adds the member to the ADMIN-mapped group", async () => {
      const { addGroupMember, scim } = setup({ mintedByApiKeyId: null });

      await addAlice(scim);

      expect(addGroupMember).toHaveBeenCalledWith({
        groupId: GROUP,
        organizationId: ORGANIZATION,
        userId: "alice",
      });
    });
  });

  describe("when an API key mints a token", () => {
    /** @scenario "A token an API key minted cannot hand braids:manage on through a group" */
    it("records the key on the token, and a person's mint records none", async () => {
      const repository = MemoryScimRepository.create();
      repository.connections.push({ organizationId: ORGANIZATION, connectionId: "okta" });
      const scim = service({ repository, grants: new GrantsFake() });

      const byKey = await scim.generateToken({
        organizationId: ORGANIZATION,
        connectionId: "okta",
        mintedByApiKeyId: "key-1",
      });
      const byPerson = await scim.generateToken({
        organizationId: ORGANIZATION,
        connectionId: "okta",
      });

      expect(
        await repository.findTokenMinter({ organizationId: ORGANIZATION, tokenId: byKey.tokenId }),
      ).toEqual({ apiKeyId: "key-1" });
      expect(
        await repository.findTokenMinter({
          organizationId: ORGANIZATION,
          tokenId: byPerson.tokenId,
        }),
      ).toEqual({ apiKeyId: null });
    });
  });
});

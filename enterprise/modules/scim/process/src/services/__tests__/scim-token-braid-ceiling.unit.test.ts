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
import { MemoryScimRepository } from "../../repositories/memory/memory.scim.repository.ts";
import type { ScimGroupRecord } from "../../repositories/scim.repository.ts";
import type { ScimUserProvisioning } from "../scim-provisioning.service.ts";
import { ScimService } from "../scim.service.ts";
import { QuietScimSyncLifecycle } from "./support/quiet-scim-sync-lifecycle.ts";

const ORGANIZATION = "org-1";
const GROUP = "group-admins";
const HASH_SCHEME = "hmac-sha256" as const;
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

function service({ repository, grants }: { repository: MemoryScimRepository; grants: GrantsFake }) {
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

/** Alice, a member, alone in the store with the mapped group and nothing in it yet. */
function seededStore(): MemoryScimRepository {
  const repository = MemoryScimRepository.create();
  repository.users.set("alice", {
    id: "alice",
    name: "Alice",
    email: "alice@acme.com",
    emailVerified: false,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    lastLoginAt: null,
    deactivatedAt: null,
  });
  repository.memberships.push({ organizationId: ORGANIZATION, userId: "alice", role: "MEMBER" });
  repository.groups.push(adminsGroup);
  return repository;
}

/** The token a SCIM write arrives on, minted by a key or (null) by a person. */
async function mintToken({
  repository,
  mintedByApiKeyId,
}: {
  repository: MemoryScimRepository;
  mintedByApiKeyId: string | null;
}): Promise<string> {
  const { id } = await repository.createToken({
    organizationId: ORGANIZATION,
    connectionId: "okta",
    hashedToken: `stored-${mintedByApiKeyId ?? "person"}`,
    hashScheme: HASH_SCHEME,
    description: null,
    mintedByApiKeyId,
  });
  return id;
}

/** A group mapped to one role at organization scope, pushed to by a token of this minter. */
async function setup({
  mintedByApiKeyId,
  role = "ADMIN",
  customPermissions = [],
}: {
  mintedByApiKeyId: string | null;
  role?: "ADMIN" | "MEMBER" | "CUSTOM";
  customPermissions?: string[];
}) {
  const repository = seededStore();
  const tokenId = await mintToken({ repository, mintedByApiKeyId });
  const grants = new GrantsFake();
  grants.listGroupBindings.mockResolvedValue([adminBinding(role)]);
  grants.findRolePermissions.mockResolvedValue([
    { id: "role-braider", name: "Braider", permissions: customPermissions },
  ]);
  return { repository, tokenId, grants, scim: service({ repository, grants }) };
}

function groupMembers(repository: MemoryScimRepository): Promise<string[]> {
  return repository.findGroupMemberIds({ groupId: GROUP });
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

function replaceWithAlice({ scim, tokenId }: { scim: ScimService; tokenId: string }) {
  return scim.replaceGroup({
    organizationId: ORGANIZATION,
    externalScimId: GROUP,
    connectionId: null,
    tokenId,
    request: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      displayName: "Admins",
      members: [{ value: "alice" }],
    },
  });
}

function addAlice({ scim, tokenId }: { scim: ScimService; tokenId: string }) {
  return scim.updateGroup({
    organizationId: ORGANIZATION,
    externalScimId: GROUP,
    connectionId: null,
    tokenId,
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
      const { repository, tokenId, scim } = await setup({ mintedByApiKeyId: "key-1" });

      await expect(addAlice({ scim, tokenId })).rejects.toMatchObject(REFUSED);
      expect(await groupMembers(repository)).toEqual([]);
    });

    /** @scenario "A token an API key minted cannot hand braids:manage on through a group" */
    it("refuses a whole-group replace that adds them too", async () => {
      const { repository, tokenId, scim } = await setup({ mintedByApiKeyId: "key-1" });

      await expect(replaceWithAlice({ scim, tokenId })).rejects.toMatchObject(REFUSED);
      expect(await groupMembers(repository)).toEqual([]);
    });

    /** @scenario "A token an API key minted cannot hand braids:manage on through a group" */
    it("refuses a group whose custom role lists braids:manage", async () => {
      const { repository, tokenId, scim } = await setup({
        mintedByApiKeyId: "key-1",
        role: "CUSTOM",
        customPermissions: ["braids:manage", "project:view"],
      });

      await expect(addAlice({ scim, tokenId })).rejects.toMatchObject(REFUSED);
      expect(await groupMembers(repository)).toEqual([]);
    });
  });

  describe("when the group confers nothing the key lacked", () => {
    /** @scenario "A token an API key minted still fills a group that does not braid" */
    it("adds the member", async () => {
      const { repository, tokenId, scim } = await setup({
        mintedByApiKeyId: "key-1",
        role: "MEMBER",
      });

      await addAlice({ scim, tokenId });

      expect(await groupMembers(repository)).toEqual(["alice"]);
    });
  });

  describe("when the person is already in the ADMIN group and a removal lands mid-write", () => {
    /** Alice is in the group at the ceiling's read, then gone before the write. */
    async function raced() {
      const repository = seededStore();
      repository.groupMembers.push({ groupId: GROUP, userId: "alice" });
      const tokenId = await mintToken({ repository, mintedByApiKeyId: "key-1" });
      const grants = new GrantsFake();
      grants.listGroupBindings.mockImplementation(async () => {
        await repository.removeGroupMembers({ groupId: GROUP, userIds: ["alice"] });
        return [adminBinding()];
      });
      return { repository, tokenId, scim: service({ repository, grants }) };
    }

    /** @scenario "A token an API key minted never re-adds someone removed while its write was in flight" */
    it("a PATCH restating them writes no membership", async () => {
      const { repository, tokenId, scim } = await raced();

      await addAlice({ scim, tokenId });

      expect(await groupMembers(repository)).toEqual([]);
    });

    /** @scenario "A token an API key minted never re-adds someone removed while its write was in flight" */
    it("a PUT restating them writes no membership", async () => {
      const { repository, tokenId, scim } = await raced();

      await replaceWithAlice({ scim, tokenId });

      expect(await groupMembers(repository)).toEqual([]);
    });
  });

  describe("when the group's only ADMIN binding has ended", () => {
    async function ended() {
      const fixture = await setup({ mintedByApiKeyId: "key-1" });
      fixture.grants.listGroupBindings.mockResolvedValue([
        { ...adminBinding(), expiresAt: new Date(Date.now() - 60_000) },
      ]);
      return fixture;
    }

    /** @scenario "An ended group binding does not count against a key-minted token's ceiling" */
    it("a PATCH adds the member", async () => {
      const { repository, tokenId, scim } = await ended();

      await addAlice({ scim, tokenId });

      expect(await groupMembers(repository)).toEqual(["alice"]);
    });

    /** @scenario "An ended group binding does not count against a key-minted token's ceiling" */
    it("a PUT adds the member", async () => {
      const { repository, tokenId, scim } = await ended();

      await replaceWithAlice({ scim, tokenId });

      expect(await groupMembers(repository)).toEqual(["alice"]);
    });
  });

  describe("when the token's row is gone by the time the write asks who minted it", () => {
    /** A key-minted token revoked after the request authenticated: its row is deleted. */
    async function revoked() {
      const fixture = await setup({ mintedByApiKeyId: "key-1", role: "MEMBER" });
      await fixture.repository.revokeToken({
        organizationId: ORGANIZATION,
        tokenId: fixture.tokenId,
      });
      return fixture;
    }

    /** @scenario "A token whose row is gone mid-request writes no group membership" */
    it("refuses the PATCH with a SCIM 401 and writes no membership", async () => {
      const { repository, tokenId, scim } = await revoked();

      await expect(addAlice({ scim, tokenId })).rejects.toMatchObject({
        code: "scim_protocol_refusal",
        meta: { scimStatus: "401" },
      });
      expect(await groupMembers(repository)).toEqual([]);
    });

    /** @scenario "A token whose row is gone mid-request writes no group membership" */
    it("refuses the PUT with a SCIM 401 and writes no membership", async () => {
      const { repository, tokenId, scim } = await revoked();

      await expect(replaceWithAlice({ scim, tokenId })).rejects.toMatchObject({
        code: "scim_protocol_refusal",
        meta: { scimStatus: "401" },
      });
      expect(await groupMembers(repository)).toEqual([]);
    });
  });

  describe("when a person minted the token", () => {
    /** @scenario "A token a person minted still adds members to a group mapped to ADMIN" */
    it("adds the member to the ADMIN-mapped group", async () => {
      const { repository, tokenId, scim } = await setup({ mintedByApiKeyId: null });

      await addAlice({ scim, tokenId });

      expect(await groupMembers(repository)).toEqual(["alice"]);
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

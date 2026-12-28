// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The organization's seat for new directory members decides where a SCIM create lands.
 * @see specs/licensing/seat-limit-at-provisioning.feature
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { DirectorySeat } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserProfile } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { GrantsFake } from "../../__tests__/support/grants-fake.ts";
import { HeldConnectionsFake } from "../../__tests__/support/held-connections-fake.ts";
import {
  MembersFake,
  OrganizationAdministrationFake,
} from "../../__tests__/support/organization-administration-fake.ts";
import { MemoryScimRepository } from "../../repositories/memory/memory.scim.repository.ts";
import type { ScimUserProvisioning } from "../scim-provisioning.service.ts";
import type { ScimSeats } from "../scim-seat-lease.service.ts";
import { ScimService } from "../scim.service.ts";
import { QuietScimSyncLifecycle } from "./support/quiet-scim-sync-lifecycle.ts";

const ORGANIZATION_ID = "org-1";

const person: UserProfile = {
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
};

/** Five full seats, none in use, and as many Lite Member seats as the test says. */
function planWith({
  maxMembersLite,
}: {
  maxMembersLite: number;
}): Pick<EntitlementApi, "getActivePlan"> {
  return createApiFixture<Pick<EntitlementApi, "getActivePlan">>({
    getActivePlan: async () => ({
      planSource: "free" as const,
      type: "ENTERPRISE",
      name: "Enterprise",
      free: false,
      maxMembers: 5,
      maxMembersLite,
      maxMembersDeveloper: 0,
      maxMessagesPerMonth: 1,
      canPublish: true,
      prices: { USD: 0, EUR: 0 },
    }),
  });
}

const freeSeats: ScimSeats = {
  countMemberSeats: async () => ({ fullMembers: 0, liteMembers: 0, developers: 0 }),
  findLiveHoldUserIds: async () => [],
  withSeatLock: ({ work }) => work({ assertHeld: async () => {} }),
};

async function provision({
  directorySeat,
  maxMembersLite = 10,
}: {
  directorySeat: DirectorySeat;
  maxMembersLite?: number;
}) {
  const repository = MemoryScimRepository.create();
  repository.users.set(person.id, person);
  const users = createApiFixture<ScimUserProvisioning>({
    findByEmail: vi.fn(async () => null),
    findById: vi.fn(async () => person),
    create: vi.fn(async () => person),
  });
  const service = ScimService.create({
    members: new MembersFake(directorySeat),
    connections: HeldConnectionsFake.of(),
    prisma: repository,
    writer: new GrantsFake(),
    users,
    costCenterFacts: { recordCostCenterChanged: vi.fn(async () => undefined) },
    organization: new OrganizationAdministrationFake(),
    entitlements: planWith({ maxMembersLite }),
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: false,
    tokenPepper: "scim-test-pepper",
    seats: freeSeats,
  });
  await service.createUser({
    organizationId: ORGANIZATION_ID,
    request: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: "alice@acme.com",
    },
  });
  return repository.memberships.filter((row) => row.organizationId === ORGANIZATION_ID);
}

describe("a directory creating a person while full seats are free", () => {
  describe("given the organization lands new directory members on a full seat", () => {
    /** @scenario "A SCIM create within the seats admits a full member" */
    it("admits a full member", async () => {
      const memberships = await provision({ directorySeat: "FULL" });

      expect(memberships).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          userId: person.id,
          role: "MEMBER",
          disabled: false,
          seatPendingLite: false,
        },
      ]);
    });
  });

  describe("given the organization lands new directory members on a Lite Member seat", () => {
    /** @scenario "A SCIM create lands on a Lite Member seat when the organization chose Lite" */
    it("admits a Lite Member though a full seat is free", async () => {
      const memberships = await provision({ directorySeat: "LITE" });

      expect(memberships).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          userId: person.id,
          role: "EXTERNAL",
          disabled: false,
          seatPendingLite: false,
        },
      ]);
    });

    /** @scenario "A Lite directory seat with no Lite Member seat left holds the person pending" */
    it("holds the person pending when no Lite Member seat is left", async () => {
      const memberships = await provision({ directorySeat: "LITE", maxMembersLite: 0 });

      expect(memberships).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          userId: person.id,
          role: "EXTERNAL",
          disabled: true,
          seatPendingLite: true,
        },
      ]);
    });
  });
});

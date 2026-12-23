// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A directory push mints its account under SCIM's own system actor, so user's created fact tells
 * it apart and the one-account-per-inbox rule leaves it alone after the fact (ADR-221 v11).
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { CreateUserInput, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { GrantsFake } from "../../__tests__/support/grants-fake.ts";
import { HeldConnectionsFake } from "../../__tests__/support/held-connections-fake.ts";
import {
  MembersFake,
  OrganizationAdministrationFake,
} from "../../__tests__/support/organization-administration-fake.ts";
import { MemoryScimRepository } from "../../repositories/memory/memory.scim.repository.ts";
import type { ScimUserProvisioning } from "../scim-provisioning.service.ts";
import { ScimService } from "../scim.service.ts";
import { QuietScimSyncLifecycle } from "./support/quiet-scim-sync-lifecycle.ts";

const person: UserProfile = {
  id: "user-1",
  name: null,
  email: "sam+svc@acme.example",
  emailVerified: false,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastLoginAt: null,
  deactivatedAt: null,
};

const plan: Pick<EntitlementApi, "getActivePlan"> = {
  getActivePlan: async () => ({
    planSource: "free" as const,
    type: "ENTERPRISE",
    name: "Enterprise",
    free: false,
    maxMembers: 10,
    maxMembersLite: 10,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 1,
    canPublish: true,
    prices: { USD: 0, EUR: 0 },
  }),
};

/** A directory with a full seat free; user's mint is recorded as asked. */
function directoryOver() {
  const repository = MemoryScimRepository.create();
  repository.users.set(person.id, person);
  const minted: CreateUserInput[] = [];
  const users = createApiFixture<ScimUserProvisioning>(
    {
      findByEmail: async () => (minted.length > 0 ? person : null),
      findById: async () => person,
      create: async (input) => {
        minted.push(input);
        return person;
      },
    },
    "UserApi",
  );
  const service = ScimService.create({
    members: new MembersFake(),
    connections: HeldConnectionsFake.of(),
    prisma: repository,
    writer: new GrantsFake(),
    users,
    costCenterFacts: { recordCostCenterChanged: async () => undefined },
    organization: new OrganizationAdministrationFake(),
    entitlements: plan,
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: false,
    tokenPepper: "scim-test-pepper",
    seats: {
      countMemberSeats: async () => ({ fullMembers: 1, liteMembers: 0, developers: 0 }),
      findLiveHoldUserIds: async () => [],
      withSeatLock: ({ work }) => work({ assertHeld: async () => {} }),
    },
  });
  const push = () =>
    service.createUser({
      organizationId: "org-1",
      request: {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: "sam+svc@acme.example",
      },
    });
  return { minted, push };
}

describe("a directory push that mints an account", () => {
  describe("when the person has no account yet", () => {
    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("asks user to mint it under SCIM's system actor", async () => {
      const { minted, push } = directoryOver();

      await push();

      expect(minted).toEqual([
        expect.objectContaining({
          email: "sam+svc@acme.example",
          actor: { type: "system", id: "system:scim" },
        }),
      ]);
    });
  });
});

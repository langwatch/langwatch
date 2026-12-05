// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A directory push asks organization's plus-address rule before it mints an account (ADR-221):
 * a refused address answers a SCIM 400 naming the refusal, and no user is created.
 * @see specs/auth/sign-up-plus-address.feature
 */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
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
import { ScimService } from "../scim.service.ts";
import { QuietScimSyncLifecycle } from "./support/quiet-scim-sync-lifecycle.ts";

const bot: UserProfile = {
  id: "user-bot",
  name: "Build Bot",
  email: "bot+7@acme.example",
  emailVerified: false,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date("2024-01-01T00:00:00Z"),
  updatedAt: new Date("2024-01-02T00:00:00Z"),
  lastLoginAt: null,
  deactivatedAt: null,
};

/** A licence with seats to spare, so only the plus-address rule can refuse the push. */
class RoomyPlan implements Pick<EntitlementApi, "getActivePlan"> {
  async getActivePlan() {
    return {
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
    };
  }
}

function directoryOver() {
  const members = new MembersFake();
  const repository = MemoryScimRepository.create();
  repository.users.set(bot.id, bot);
  const users = {
    findByEmail: vi.fn(async () => null),
    findById: vi.fn(async () => bot),
    create: vi.fn(async () => bot),
  } satisfies ScimUserProvisioning;
  const service = ScimService.create({
    members,
    connections: HeldConnectionsFake.of(),
    prisma: repository,
    writer: new GrantsFake(),
    users,
    costCenterFacts: { recordCostCenterChanged: vi.fn(async () => undefined) },
    organization: new OrganizationAdministrationFake(),
    entitlements: new RoomyPlan(),
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: false,
    tokenPepper: "scim-test-pepper",
    seats: {
      countMemberSeats: async () => ({ fullMembers: 1, liteMembers: 0, developers: 0 }),
      findLiveHoldUserIds: async () => [],
      withSeatLock: ({ work }) => work({ assertHeld: async () => {} }),
    },
  });
  const push = (userName: string) =>
    service.createUser({
      organizationId: "org-1",
      request: { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName },
    });
  return { members, users, push };
}

describe("a directory push of a new user", () => {
  describe("when organization's rule refuses the plus address", () => {
    /** @scenario "SCIM provisioning refuses a plus address before minting the user" */
    it("answers a SCIM 400 naming the refusal and creates no user", async () => {
      const { members, users, push } = directoryOver();
      members.checkPlusAddressSignUp.mockResolvedValue({
        allowed: false,
        reason: "plus_address",
        domain: "acme.example",
      });

      const failure = await push("bot+7@acme.example").then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toMatchObject({
        code: "scim_protocol_refusal",
        response: { status: "400", detail: expect.stringContaining("auth_sign_up_plus_address") },
      });
      expect(members.checkPlusAddressSignUp).toHaveBeenCalledWith({ email: "bot+7@acme.example" });
      expect(users.create).not.toHaveBeenCalled();
    });
  });

  describe("when the rule admits the address", () => {
    it("mints the user as before", async () => {
      const { users, push } = directoryOver();

      await push("bot+7@acme.example");

      expect(users.create).toHaveBeenCalledTimes(1);
    });
  });
});

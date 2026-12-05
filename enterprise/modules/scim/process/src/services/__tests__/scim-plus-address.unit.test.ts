// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A directory push never asks the one-account-per-inbox rule (ADR-221): a plus address is minted
 * as any address is, and organization is asked nothing about it.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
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

/** A licence with seats to spare, so nothing refuses the push. */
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

describe("a directory push of a new plus address", () => {
  /** @scenario "SCIM provisioning does not ask the inbox rule" */
  it("mints the user without asking organization about the inbox", async () => {
    const { members, users, push } = directoryOver();

    await push("bot+7@acme.example");

    expect(users.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: "bot+7@acme.example" }),
    );
    expect(Object.keys(members)).not.toContain("checkPlusAddressSignUp");
  });
});

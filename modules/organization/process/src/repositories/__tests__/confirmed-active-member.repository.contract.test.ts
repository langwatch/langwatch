/**
 * @vitest-environment node
 * The memory twin of the confirmed-member existence query; the Postgres tier answers the same
 * cases in the prisma/__tests__ confirmed-member integration test beside the repository.
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { OrganizationUserRole } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../memory/memory.organization.database.ts";

const EPOCH = Temporal.Instant.fromEpochMilliseconds(0);

function organizations() {
  const memory = MemoryOrganizationDatabase.create();
  const repository = MemoryOrganizationMembershipRepository.create({ memory });
  const member = ({
    organizationId,
    userId,
    confirmed,
    disabled = false,
    deactivated = false,
  }: {
    organizationId: string;
    userId: string;
    confirmed: boolean;
    disabled?: boolean;
    deactivated?: boolean;
  }) => {
    memory.users.set(userId, {
      id: userId,
      name: userId,
      email: `${userId}@acme.test`,
      deactivatedAt: deactivated ? EPOCH : null,
      emailVerified: confirmed,
    });
    memory.organizationUsers.push({
      userId,
      organizationId,
      role: OrganizationUserRole.MEMBER,
      disabledAt: disabled ? EPOCH : null,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    });
  };

  return { repository, member };
}

describe("given the memory membership repository", () => {
  describe("when only disabled, deactivated or unconfirmed members exist", () => {
    it("answers false, and a confirmed member of another organization does not count", async () => {
      const { repository, member } = organizations();
      member({ organizationId: "org_lonely", userId: "sam", confirmed: false });
      member({ organizationId: "org_lonely", userId: "kim", confirmed: true, disabled: true });
      member({ organizationId: "org_lonely", userId: "lee", confirmed: true, deactivated: true });
      member({ organizationId: "org_elsewhere", userId: "ann", confirmed: true });

      await expect(
        repository.hasConfirmedActiveMember({ organizationId: "org_lonely" }),
      ).resolves.toBe(false);
    });
  });

  describe("when one enabled, active member has confirmed", () => {
    it("answers true", async () => {
      const { repository, member } = organizations();
      member({ organizationId: "org_vouched", userId: "sam", confirmed: false });
      member({ organizationId: "org_vouched", userId: "kim", confirmed: true });

      await expect(
        repository.hasConfirmedActiveMember({ organizationId: "org_vouched" }),
      ).resolves.toBe(true);
    });
  });
});

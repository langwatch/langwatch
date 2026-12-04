/**
 * An ownerless project key is judged by its organization: it passes the door's email check only
 * while an active member has confirmed their address (ADR-220 decision 4).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { OrganizationUserRole } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { OrganizationConfirmedMemberService } from "../organization-confirmed-member.service.ts";

const EPOCH = Temporal.Instant.fromEpochMilliseconds(0);

function installed() {
  const memory = MemoryOrganizationDatabase.create();
  const service = OrganizationConfirmedMemberService.create({
    repository: MemoryOrganizationMembershipRepository.create({ memory }),
  });

  const member = ({
    userId,
    confirmed,
    disabled = false,
    deactivated = false,
  }: {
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
      organizationId: "org_acme",
      role: OrganizationUserRole.MEMBER,
      disabledAt: disabled ? EPOCH : null,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    });
  };

  return { service, member };
}

describe("given an organization holding an ownerless project key", () => {
  describe("when no active member has confirmed their address", () => {
    /** @scenario "An ownerless project key is refused when its organization holds no confirmed member" */
    it("answers that it holds no confirmed member, a disabled or deactivated one not counting", async () => {
      const { service, member } = installed();
      member({ userId: "sam", confirmed: false });
      member({ userId: "kim", confirmed: true, disabled: true });
      member({ userId: "lee", confirmed: true, deactivated: true });

      await expect(service.holdsConfirmedMember({ organizationId: "org_acme" })).resolves.toBe(
        false,
      );
    });
  });

  describe("when one active member has confirmed their address", () => {
    /** @scenario "An ownerless project key passes when its organization holds a confirmed member" */
    it("answers that it holds a confirmed member", async () => {
      const { service, member } = installed();
      member({ userId: "sam", confirmed: false });
      member({ userId: "kim", confirmed: true });

      await expect(service.holdsConfirmedMember({ organizationId: "org_acme" })).resolves.toBe(
        true,
      );
    });
  });
});

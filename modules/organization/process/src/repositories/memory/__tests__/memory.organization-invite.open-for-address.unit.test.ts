/**
 * @vitest-environment node
 * An operator's read of every open invitation on one address, in any organization.
 * Spec: modules/staff-access/specs/staff-access-lease.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationInviteRepository } from "../memory.organization-invite.repository.ts";
import {
  MemoryOrganizationDatabase,
  type MemoryOrganizationInviteRow,
} from "../memory.organization.database.ts";

const STAMP = Temporal.Instant.from("2031-01-01T00:00:00Z");

function seed(rows: readonly Partial<MemoryOrganizationInviteRow>[]) {
  const memory = MemoryOrganizationDatabase.create();
  rows.forEach((row, index) => {
    memory.invites.set(`invite_${index}`, {
      id: `invite_${index}`,
      email: "sam@acme.example",
      inviteCode: `code_${index}`,
      expiration: null,
      status: "PENDING",
      organizationId: "org_1",
      teamIds: "",
      teamAssignments: null,
      role: "MEMBER",
      requestedBy: null,
      subscriptionId: null,
      acceptedByUserId: null,
      acceptedViaIdentifierId: null,
      createdAt: STAMP,
      updatedAt: STAMP,
      ...row,
    });
  });
  return MemoryOrganizationInviteRepository.create({ memory });
}

describe("MemoryOrganizationInviteRepository.findOpenInvitesForAddress()", () => {
  describe("when an address holds invitations in several organizations", () => {
    it("answers every open one, whatever case the address was stored in", async () => {
      const invites = seed([
        { email: "Sam@Acme.Example", organizationId: "org_1", status: "PENDING" },
        { organizationId: "org_2", status: "WAITING_APPROVAL" },
        { organizationId: "org_3", status: "PAYMENT_PENDING" },
      ]);

      await expect(
        invites.findOpenInvitesForAddress({ address: "sam@acme.example" }),
      ).resolves.toEqual(
        expect.arrayContaining([
          { organizationId: "org_1", inviteId: "invite_0" },
          { organizationId: "org_2", inviteId: "invite_1" },
          { organizationId: "org_3", inviteId: "invite_2" },
        ]),
      );
    });

    it("leaves out accepted, expired and other people's invitations", async () => {
      const invites = seed([
        { status: "ACCEPTED" },
        { expiration: Temporal.Instant.from("2020-01-01T00:00:00Z") },
        { email: "kim@acme.example" },
        { status: "PENDING", organizationId: "org_9" },
      ]);

      await expect(
        invites.findOpenInvitesForAddress({ address: "SAM@acme.example" }),
      ).resolves.toEqual([{ organizationId: "org_9", inviteId: "invite_3" }]);
    });
  });
});

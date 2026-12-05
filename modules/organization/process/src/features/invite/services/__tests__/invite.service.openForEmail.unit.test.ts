/**
 * @vitest-environment node
 * Spec: modules/staff-access/specs/staff-access-lease.feature
 * The open invitations on one address, read from the memory twin whatever case was typed.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationInviteRepository } from "../../../../repositories/memory/memory.organization-invite.repository.ts";
import { MemoryOrganizationDatabase } from "../../../../repositories/memory/memory.organization.database.ts";
import { plusAddressPolicyOnCloud } from "../../../../services/__tests__/support/plus-address-policy.ts";
import { OrganizationInvitationsService } from "../organization-invitations.service.ts";

const STAMP = Temporal.Instant.from("2031-01-01T00:00:00Z");

/** The service over the memory twin, holding one invitation per `{ id, email, status }`. */
function invitationsOver(rows: { id: string; email: string; status: "PENDING" | "ACCEPTED" }[]) {
  const memory = MemoryOrganizationDatabase.create();
  for (const { id, email, status } of rows) {
    memory.invites.set(id, {
      id,
      email,
      inviteCode: `code_${id}`,
      expiration: null,
      status,
      organizationId: `org_${id}`,
      teamIds: "",
      teamAssignments: null,
      role: "MEMBER",
      requestedBy: null,
      subscriptionId: null,
      acceptedByUserId: null,
      acceptedViaIdentifierId: null,
      createdAt: STAMP,
      updatedAt: STAMP,
    });
  }
  return OrganizationInvitationsService.create({
    repository: MemoryOrganizationInviteRepository.create({ memory }),
    invites: createApiFixture({}),
    throttle: createApiFixture({}),
    baseHost: "https://app.acme.example",
    identity: createApiFixture({}),
    userDirectory: createApiFixture({}),
    notices: createApiFixture({}),
    plusAddresses: plusAddressPolicyOnCloud(),
  });
}

describe("OrganizationInvitationsService.findOpenByEmail()", () => {
  it("answers the open invitations on an address typed in another case, with spaces", async () => {
    const service = invitationsOver([
      { id: "a", email: "sam@acme.example", status: "PENDING" },
      { id: "b", email: "sam@acme.example", status: "ACCEPTED" },
      { id: "c", email: "tom@acme.example", status: "PENDING" },
    ]);

    await expect(service.findOpenByEmail({ email: "  Sam@Acme.Example " })).resolves.toEqual([
      { organizationId: "org_a", inviteId: "a" },
    ]);
  });

  it("matches nobody for a blank address", async () => {
    const service = invitationsOver([{ id: "a", email: "", status: "PENDING" }]);

    await expect(service.findOpenByEmail({ email: "  " })).resolves.toEqual([]);
  });
});

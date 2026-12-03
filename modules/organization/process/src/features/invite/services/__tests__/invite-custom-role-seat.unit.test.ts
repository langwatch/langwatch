/**
 * Invite creation classifies new invitations by the custom roles they name, read by id, so an
 * organisation's thousands of API key roles are never loaded to check one invitation.
 * @see modules/organization/specs/seat-peak.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationInviteRepository } from "../../../../repositories/memory/memory.organization-invite.repository.ts";
import { MemoryOrganizationDatabase } from "../../../../repositories/memory/memory.organization.database.ts";
import type { OrganizationInviteSeatCensus } from "../../../../rules/invite-contracts.rules.ts";
import { InviteService } from "../invite.service.ts";

const ORGANIZATION_ID = "org-acme";
const EDITOR_ROLE = "role-editor";
const VIEWER_ROLE = "role-viewer";

/** ACME: every full seat in use, Lite seats free, a role nobody holds yet, and 2,000 key roles. */
function acmeAtItsFullSeatCap(): InviteService {
  const memory = MemoryOrganizationDatabase.create();
  const role = (id: string, kind: string, permissions: string[]) =>
    memory.customRoles.set(id, {
      id,
      organizationId: ORGANIZATION_ID,
      name: id,
      kind,
      permissions,
    });
  role(EDITOR_ROLE, "custom", ["traces:manage"]);
  role(VIEWER_ROLE, "custom", ["traces:view"]);
  for (let i = 0; i < 2_000; i++) role(`apikey-role-${i}`, "system_api_key", ["traces:view"]);
  const seats: OrganizationInviteSeatCensus = {
    getMemberCount: async () => 5,
    getMembersLiteCount: async () => 0,
    isViewOnlyCustomRole: (permissions) => permissions.every((p) => p.endsWith(":view")),
    findHeldEmails: async () => [],
    takeBackHeldSeat: async () => false,
    withSeatLock: ({ work }) => work({ assertHeld: async () => {} }),
  };
  return InviteService.create({
    invites: MemoryOrganizationInviteRepository.create({ memory }),
    seats,
    plans: createApiFixture<Pick<EntitlementApi, "getActivePlan">>({
      getActivePlan: async () =>
        ({ maxMembers: 5, maxMembersLite: 5, overrideAddingLimitations: false }) as Awaited<
          ReturnType<EntitlementApi["getActivePlan"]>
        >,
    }),
    grants: createApiFixture<AuthzApi>(),
    roles: {} as never,
    throttle: {} as never,
    baseHost: "https://app.langwatch.ai",
  });
}

describe("given every full seat is in use and the organisation holds thousands of key roles", () => {
  describe("when an administrator invites an external person with a role that edits", () => {
    /** @scenario "Seat reads load only the custom roles members and invitations reference" */
    it("refuses, as the role the invitation names takes a full seat", async () => {
      await expect(
        acmeAtItsFullSeatCap().checkLicenseLimits({
          organizationId: ORGANIZATION_ID,
          newInvites: [{ role: "EXTERNAL", teams: [{ customRoleId: EDITOR_ROLE }] }],
        }),
      ).rejects.toMatchObject({ code: "member_seat_limit_reached" });
    });
  });

  describe("when an administrator invites an external person with a view-only role", () => {
    it("lets the invitation through on a Lite seat", async () => {
      await expect(
        acmeAtItsFullSeatCap().checkLicenseLimits({
          organizationId: ORGANIZATION_ID,
          newInvites: [{ role: "EXTERNAL", teams: [{ customRoleId: VIEWER_ROLE }] }],
        }),
      ).resolves.toBeUndefined();
    });
  });
});

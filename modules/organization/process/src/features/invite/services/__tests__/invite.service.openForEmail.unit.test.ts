/**
 * @vitest-environment node
 * Spec: modules/staff-access/specs/staff-access-lease.feature
 * The open invitations on one address, asked of the repository in its lower-case, trimmed form.
 */
import { describe, expect, it, vi } from "vitest";

import { OrganizationInvitationsService } from "../organization-invitations.service.ts";

describe("OrganizationInvitationsService.findOpenByEmail()", () => {
  it("asks for the address trimmed and lower-cased and passes the refs through", async () => {
    const findOpenInvitesForAddress = vi.fn(async () => [
      { organizationId: "org_1", inviteId: "invite_1" },
    ]);
    const service = OrganizationInvitationsService.create({
      repository: { findOpenInvitesForAddress },
    } as never);

    await expect(service.findOpenByEmail({ email: "  Sam@Acme.Example " })).resolves.toEqual([
      { organizationId: "org_1", inviteId: "invite_1" },
    ]);
    expect(findOpenInvitesForAddress).toHaveBeenCalledWith({ address: "sam@acme.example" });
  });

  it("matches nobody for a blank address", async () => {
    const findOpenInvitesForAddress = vi.fn(async () => []);
    const service = OrganizationInvitationsService.create({
      repository: { findOpenInvitesForAddress },
    } as never);

    await expect(service.findOpenByEmail({ email: "  " })).resolves.toEqual([]);
    expect(findOpenInvitesForAddress).not.toHaveBeenCalled();
  });
});

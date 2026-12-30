/**
 * The organization's seat for new directory members, over the membership twin: what a first
 * single sign-on writes, and what enabling a person held for a Lite Member seat admits.
 * @see specs/licensing/seat-limit-at-provisioning.feature
 */
import { OrganizationUserRole } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import type {
  OrganizationGrantCache,
  OrganizationSeatRevocationNotice,
} from "../organization-member-role.service.ts";
import { OrganizationMembershipService } from "../organization-membership.service.ts";
import type { OrganizationCreationNotice } from "../organization-provisioning.service.ts";
import type { OrganizationSeatLicense } from "../organization-seat-license.service.ts";
import { withSeatHolds } from "./support/seat-holds.ts";

const ORGANIZATION = "org-123";
const PERSON = "user-456";
const ADMIN = "admin-789";

let memory: MemoryOrganizationDatabase;
let service: OrganizationMembershipService;
let free: { members: boolean; membersLite: boolean };
let attached: unknown[];
let completed: unknown[];
let enabled: unknown[];
let admitted: unknown[];

function seedOrganization(seats: {
  directorySeat: "FULL" | "LITE";
  joinerRole?: "MEMBER" | "DEVELOPER";
}): void {
  const now = nowInstant();
  memory.organizations.set(ORGANIZATION, {
    id: ORGANIZATION,
    name: "Acme",
    slug: "acme",
    supportContact: null,
    presenceEnabled: false,
    traceSharingEnabled: false,
    primaryIntent: null,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    stripeCustomerId: null,
    createdAt: now,
    updatedAt: now,
    ...seats,
  });
  memory.users.set(PERSON, { id: PERSON, name: null, email: null, deactivatedAt: null });
}

function membershipOf(userId: string) {
  return memory.organizationUsers.find(
    (row) => row.organizationId === ORGANIZATION && row.userId === userId,
  );
}

beforeEach(() => {
  memory = MemoryOrganizationDatabase.create();
  free = { members: true, membersLite: true };
  attached = [];
  completed = [];
  enabled = [];
  admitted = [];
  const seats = createApiFixture<OrganizationSeatLicense>({
    withSeat: ({ work }) => work({ assertHeld: async () => {} }),
    checkLimit: async ({ resource }) => {
      const allowed = resource === "members" ? free.members : free.membersLite;
      return { allowed, limitType: resource, current: allowed ? 0 : 1, max: 1 };
    },
  });
  service = OrganizationMembershipService.create({
    workspaceNotices: { personalWorkspaceArchived: () => Promise.resolve() },
    memberNotices: { memberRemoved: async () => {}, memberDepartmentChanged: async () => {} },
    ...withSeatHolds({
      repository: MemoryOrganizationMembershipRepository.create({ memory }),
      memory,
    }),
    creations: createApiFixture<OrganizationCreationNotice>(),
    seats,
    seatNotices: createApiFixture<OrganizationSeatRevocationNotice>({
      memberAdmitted: (input) => {
        admitted.push(input);
      },
      memberEnabled: async (input) => {
        enabled.push(input);
      },
    }),
    grantCache: createApiFixture<OrganizationGrantCache>({
      invalidateOrganization: async () => {},
    }),
    testArrivals: { standingFor: async () => ({ testing: false }) as const },
    ceiling: { assertWithinCaller: async () => {} },
    admissions: {
      attachBindings: async (input) => {
        attached.push(input);
        return { attached: [], duplicates: [] };
      },
      completeAdmission: async (input) => {
        completed.push(input);
        return true;
      },
    },
  });
});

describe("given an organization that lands new directory members on a Lite Member seat", () => {
  beforeEach(() => seedOrganization({ directorySeat: "LITE" }));

  describe("when a first single sign-on arrives though a full seat is free", () => {
    /** @scenario "A first single sign-on lands on a Lite Member seat when the organization chose Lite" */
    it("admits them on a Lite Member seat at once", async () => {
      const admission = await service.createMembership({
        organizationId: ORGANIZATION,
        userId: PERSON,
      });

      expect(admission).toEqual({ outcome: "created", seat: "EXTERNAL", pending: false });
      expect(membershipOf(PERSON)).toMatchObject({
        role: OrganizationUserRole.EXTERNAL,
        disabledAt: null,
        seatPendingSince: null,
        seatPendingLite: false,
      });
    });
  });

  describe("when a first single sign-on arrives with no Lite Member seat left", () => {
    /** @scenario "A first single sign-on held for a Lite Member seat waits for a Lite Member seat" */
    it("holds them pending for a Lite Member seat, not a full one", async () => {
      free.membersLite = false;

      const admission = await service.createMembership({
        organizationId: ORGANIZATION,
        userId: PERSON,
      });

      expect(admission).toEqual({ outcome: "created", seat: "EXTERNAL", pending: true });
      const row = membershipOf(PERSON);
      expect(row).toMatchObject({ role: OrganizationUserRole.EXTERNAL, seatPendingLite: true });
      expect(row?.disabledAt).not.toBeNull();
      expect(row?.seatPendingSince).not.toBeNull();
    });
  });

  describe("when a join by email domain or an approved request admits somebody", () => {
    /** @scenario "A Lite directory seat leaves joins by email domain and approved requests alone" */
    it("admits them on the joiner seat with an organization-wide Member grant", async () => {
      await service.createMembership({
        organizationId: ORGANIZATION,
        userId: PERSON,
        admittedBy: { actor: { type: "user", id: ADMIN }, commandId: "approve:jr-3" },
      });

      expect(membershipOf(PERSON)).toMatchObject({
        role: OrganizationUserRole.MEMBER,
        disabledAt: null,
      });
      expect(attached).toEqual([
        expect.objectContaining({
          bindings: [expect.objectContaining({ role: "MEMBER", scopeType: "ORGANIZATION" })],
        }),
      ]);
    });
  });

  describe("when the joiner seat is Developer", () => {
    beforeEach(() => seedOrganization({ directorySeat: "LITE", joinerRole: "DEVELOPER" }));

    /** @scenario "A Lite directory seat leaves a Developer joiner seat alone" */
    it("admits a first single sign-on on the Developer seat", async () => {
      const admission = await service.createMembership({
        organizationId: ORGANIZATION,
        userId: PERSON,
      });

      expect(admission).toMatchObject({ seat: "DEVELOPER", pending: false });
      expect(membershipOf(PERSON)?.role).toBe(OrganizationUserRole.DEVELOPER);
    });
  });
});

describe("given a person held for a Lite Member seat", () => {
  beforeEach(() => {
    seedOrganization({ directorySeat: "LITE" });
    const now = nowInstant();
    memory.organizationUsers.push({
      userId: PERSON,
      organizationId: ORGANIZATION,
      role: OrganizationUserRole.EXTERNAL,
      disabledAt: now,
      seatPendingSince: now,
      seatPendingLite: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  const enable = () =>
    service.setMemberDisabled({
      organizationId: ORGANIZATION,
      userId: PERSON,
      disabled: false,
      actingUser: { id: ADMIN },
    });

  describe("when an admin enables them and a Lite Member seat is free", () => {
    /** @scenario "An admin who enables a person held for a Lite Member seat gives them the organization-wide Viewer grant" */
    it("admits them on the Lite Member seat with the organization-wide Viewer grant", async () => {
      await enable();

      const row = membershipOf(PERSON);
      expect(row).toMatchObject({
        role: OrganizationUserRole.EXTERNAL,
        disabledAt: null,
        seatPendingSince: null,
        seatPendingLite: false,
      });
      const grantId = row?.pendingSsoGrantId;
      expect(grantId).toEqual(expect.any(String));
      expect(attached).toEqual([
        expect.objectContaining({
          actor: { type: "user", id: ADMIN },
          bindings: [
            expect.objectContaining({
              bindingId: grantId,
              principal: { userId: PERSON },
              role: "VIEWER",
              scopeType: "ORGANIZATION",
              scopeId: ORGANIZATION,
            }),
          ],
        }),
      ]);
      expect(completed).toEqual([{ organizationId: ORGANIZATION, userId: PERSON, grantId }]);
      expect(admitted).toEqual([
        {
          organizationId: ORGANIZATION,
          userId: PERSON,
          role: "EXTERNAL",
          via: "seat_admission",
        },
      ]);
      expect(enabled).toHaveLength(1);
    });
  });

  describe("when an admin enables them and no Lite Member seat is free", () => {
    it("refuses the enable and leaves them held, with no grant written", async () => {
      free.membersLite = false;

      await expect(enable()).rejects.toMatchObject({ code: "member_seat_limit_reached" });

      expect(membershipOf(PERSON)).toMatchObject({
        disabledAt: expect.anything(),
        seatPendingLite: true,
      });
      expect(attached).toEqual([]);
    });
  });
});

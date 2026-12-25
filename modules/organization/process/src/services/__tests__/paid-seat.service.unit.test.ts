/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The organizations where a person holds a paid seat, as the switch-off dialog names them.
 */
import { OrganizationUserRole } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { PaidSeatService } from "../paid-seat.service.ts";

let database: MemoryOrganizationDatabase;
let paid: Set<string>;

function organization({ id, name }: { id: string; name: string }): void {
  const now = nowInstant();
  database.organizations.set(id, {
    id,
    name,
    slug: id,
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
  });
}

function seat({ organizationId, enabled }: { organizationId: string; enabled: boolean }): void {
  const now = nowInstant();
  database.organizationUsers.push({
    userId: "user_sam",
    organizationId,
    role: OrganizationUserRole.MEMBER,
    disabledAt: enabled ? null : now,
    createdAt: now,
    updatedAt: now,
  });
}

function service(): PaidSeatService {
  return PaidSeatService.create({
    memberships: MemoryOrganizationMembershipRepository.create({ memory: database }),
    plans: {
      getActivePlan: async ({ organizationId }) => ({ free: !paid.has(organizationId) }),
    },
  });
}

beforeEach(() => {
  database = MemoryOrganizationDatabase.create();
  paid = new Set(["org_paid", "org_paid_off"]);
  organization({ id: "org_paid", name: "Acme Ltd" });
  organization({ id: "org_free", name: "Sam's org" });
  organization({ id: "org_paid_off", name: "Beta Corp" });
});

describe("PaidSeatService.findPaidSeats()", () => {
  /** @scenario "The organizations where an account holds a paid seat can be read" */
  it("names only the paying organization where the seat is enabled", async () => {
    seat({ organizationId: "org_paid", enabled: true });
    seat({ organizationId: "org_free", enabled: true });
    seat({ organizationId: "org_paid_off", enabled: false });

    await expect(service().findPaidSeats({ userId: "user_sam" })).resolves.toEqual([
      { organizationId: "org_paid", organizationName: "Acme Ltd" },
    ]);
  });

  /** @scenario "The organizations where an account holds a paid seat can be read" */
  it("names nothing for a person with no seat", async () => {
    await expect(service().findPaidSeats({ userId: "user_sam" })).resolves.toEqual([]);
  });
});

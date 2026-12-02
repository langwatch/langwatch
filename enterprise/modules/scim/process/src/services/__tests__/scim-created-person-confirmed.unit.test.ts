// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A person the directory mints on a domain its organization verified is born confirmed: the
 * directory is the proof (ADR-210 decision 6). Off that domain, or an account it only links, it
 * changes nothing about the address.
 * @see modules/auth/specs/email-confirmation.feature
 */
import type { ScimCreateUserRequest } from "@langwatch/enterprise-scim-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { CreateUserInput } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { GrantsFake } from "../../__tests__/support/grants-fake.ts";
import { HeldConnectionsFake } from "../../__tests__/support/held-connections-fake.ts";
import {
  MembersFake,
  OrganizationAdministrationFake,
} from "../../__tests__/support/organization-administration-fake.ts";
import { MemoryScimRepository } from "../../repositories/memory/memory.scim.repository.ts";
import type { ScimCostCenterFacts } from "../scim-cost-center.service.ts";
import type { ScimUserProvisioning } from "../scim-provisioning.service.ts";
import { ScimService } from "../scim.service.ts";
import { QuietScimSyncLifecycle } from "./support/quiet-scim-sync-lifecycle.ts";

const openSeats = {
  countMemberSeats: async () => ({ fullMembers: 0, liteMembers: 0, developers: 0 }),
  findLiveHoldUserIds: async () => [],
  withSeatLock: <T>({
    work,
  }: {
    work: (lease: { assertHeld(): Promise<void> }) => Promise<T>;
  }): Promise<T> => work({ assertHeld: async () => {} }),
};

const ACME = "org_acme";
const OKTA = "conn_okta_primary";
const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

class EnterpriseEntitlements implements Pick<EntitlementApi, "getActivePlan"> {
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

function storedUser({
  id,
  name,
  email,
  emailVerified,
}: {
  id: string;
  name: string | null;
  email: string;
  emailVerified: boolean;
}) {
  return {
    id,
    name,
    email,
    emailVerified,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    deactivatedAt: null,
  };
}

/** user's mint over the store's rows: born confirmed only when the caller says the proof holds. */
function world() {
  const store = MemoryScimRepository.create();
  const connections = HeldConnectionsFake.of([OKTA]);
  connections.hold({ connectionId: OKTA, verifiedDomains: ["acme.test"] });
  const mints: CreateUserInput[] = [];
  const users = {
    findById: vi.fn(async ({ id }) => store.users.get(id) ?? null),
    findByEmail: vi.fn(
      async ({ email }) =>
        [...store.users.values()].find((row) => row.email?.toLowerCase() === email.toLowerCase()) ??
        null,
    ),
    create: vi.fn(async (input: CreateUserInput) => {
      mints.push(input);
      const id = `user_${store.users.size + 1}`;
      store.users.set(
        id,
        storedUser({
          id,
          name: input.name,
          email: input.email,
          emailVerified: input.addressConfirmed === true,
        }),
      );
      return store.users.get(id)!;
    }),
  } satisfies ScimUserProvisioning;
  const service = ScimService.create({
    members: new MembersFake(),
    prisma: store,
    writer: new GrantsFake(),
    users,
    costCenterFacts: {
      recordCostCenterChanged: vi.fn(async () => undefined),
    } satisfies ScimCostCenterFacts,
    organization: new OrganizationAdministrationFake(),
    entitlements: new EnterpriseEntitlements(),
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: false,
    tokenPepper: "scim-test-pepper",
    seats: openSeats,
    connections,
  });

  const confirmed = (id: string) => store.users.get(id)?.emailVerified;
  return { store, service, mints, confirmed };
}

function createRequest({ userName }: { userName: string }): ScimCreateUserRequest {
  return { schemas: [USER_SCHEMA], userName, active: true };
}

describe("an organization whose directory provisions people on a domain it verified", () => {
  describe("when the directory creates a person on that domain who holds no account", () => {
    /** @scenario "A person created by an organization's SCIM directory is confirmed" */
    it("mints the account with its address confirmed", async () => {
      const w = world();

      const created = await w.service.createUser({
        organizationId: ACME,
        connectionId: OKTA,
        request: createRequest({ userName: "ada@acme.test" }),
      });

      expect(w.confirmed(created.id)).toBe(true);
      expect(w.mints).toEqual([{ name: "ada", email: "ada@acme.test", addressConfirmed: true }]);
    });
  });

  describe("when the directory creates a person on a domain the organization has not verified", () => {
    /** @scenario "A person the SCIM directory creates outside the organization's verified domains stays unconfirmed" */
    it("mints the account with its address unconfirmed", async () => {
      const w = world();

      const created = await w.service.createUser({
        organizationId: ACME,
        connectionId: OKTA,
        request: createRequest({ userName: "ada@gmail.test" }),
      });

      expect(w.confirmed(created.id)).toBe(false);
      expect(w.mints).toEqual([{ name: "ada", email: "ada@gmail.test", addressConfirmed: false }]);
    });
  });

  describe("when the directory links to an account it did not create and changes its name", () => {
    /** @scenario "A SCIM change to a person the directory did not create leaves their confirmation as it was" */
    it("mints nothing and leaves the address unconfirmed", async () => {
      const w = world();
      w.store.users.set(
        "user_signed_up",
        storedUser({
          id: "user_signed_up",
          name: "Ada",
          email: "ada@acme.test",
          emailVerified: false,
        }),
      );

      const linked = await w.service.createUser({
        organizationId: ACME,
        connectionId: OKTA,
        request: createRequest({ userName: "ada@acme.test" }),
      });
      await w.service.updateUser({
        id: linked.id,
        organizationId: ACME,
        connectionId: OKTA,
        patchRequest: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: "replace", path: "name.givenName", value: "Augusta" }],
        },
      });

      expect(linked.id).toBe("user_signed_up");
      expect(w.mints).toEqual([]);
      expect(w.confirmed("user_signed_up")).toBe(false);
    });
  });
});

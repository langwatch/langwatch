// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A person the directory mints on a domain its organization verified is born confirmed: the
 * directory is the proof (ADR-219 decision 6). Off that domain, or an account it only links, it
 * changes nothing about the address. The accounts are the real user module's, over memory.
 * @see modules/auth/specs/email-confirmation.feature
 */
import type { ScimCreateUserRequest } from "@langwatch/enterprise-scim-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { describe, expect, it } from "vitest";

import { GrantsFake } from "../../__tests__/support/grants-fake.ts";
import { HeldConnectionsFake } from "../../__tests__/support/held-connections-fake.ts";
import {
  MembersFake,
  OrganizationAdministrationFake,
} from "../../__tests__/support/organization-administration-fake.ts";
import { MemoryScimRepository } from "../../repositories/memory/memory.scim.repository.ts";
import { ScimCostCenterFactsService } from "../scim-cost-center-facts.service.ts";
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

/** SCIM's service over the real user module: an account it mints is user's, as in production. */
function world() {
  const store = MemoryScimRepository.create();
  const connections = HeldConnectionsFake.of([OKTA]);
  connections.hold({ connectionId: OKTA, verifiedDomains: ["acme.test"] });
  const { users } = usersOverMemory();
  // One User table in Postgres, two memory stores here: SCIM's reads each row user writes.
  const shared: ScimUserProvisioning = {
    findById: (input) => users.findById(input),
    findByEmail: (input) => users.findByEmail(input),
    create: async (input) => {
      const created = await users.create(input);
      store.users.set(created.id, created);
      return created;
    },
  };
  const costCenterFacts = ScimCostCenterFactsService.create();
  costCenterFacts.connect({ recordCostCenterChanged: { send: async () => undefined } });
  const service = ScimService.create({
    members: new MembersFake(),
    prisma: store,
    writer: new GrantsFake(),
    users: shared,
    costCenterFacts,
    organization: new OrganizationAdministrationFake(),
    entitlements: new EnterpriseEntitlements(),
    lifecycle: new QuietScimSyncLifecycle(),
    provenOffboarding: false,
    tokenPepper: "scim-test-pepper",
    seats: openSeats,
    connections,
  });

  /** One account behind `email`, as user stores it; SCIM's own store reads the same row. */
  const signedUp = async ({ email }: { email: string }) => {
    const created = await users.create({ name: "Ada", email });
    store.users.set(created.id, created);
    return created;
  };
  const stored = (email: string) => users.findByEmail({ email });
  return { service, users, signedUp, stored };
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

      expect(await w.stored("ada@acme.test")).toMatchObject({
        id: created.id,
        name: "ada",
        emailVerified: true,
      });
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

      expect(await w.stored("ada@gmail.test")).toMatchObject({
        id: created.id,
        emailVerified: false,
      });
    });
  });

  describe("when the directory links to an account it did not create and changes its name", () => {
    /** @scenario "A SCIM change to a person the directory did not create leaves their confirmation as it was" */
    it("mints nothing and leaves the address unconfirmed", async () => {
      const w = world();
      const signedUp = await w.signedUp({ email: "ada@acme.test" });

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

      expect(linked.id).toBe(signedUp.id);
      expect(await w.stored("ada@acme.test")).toMatchObject({
        id: signedUp.id,
        emailVerified: false,
      });
    });
  });
});

/** @see modules/staff-access/specs/staff-access-lease.feature */
import type { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { StaffAccessLeaseService } from "../staff-access-lease.service.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");
const CREATED = new Date(AT.epochMilliseconds - 60 * 60 * 1000);
const SAM = { id: "user_sam", email: "sam@acme.example", createdAt: CREATED, deactivatedAt: null };
const ORG = "org_sam";

type Peers = {
  users: Pick<UserApi, "findById" | "findAccountsOnDomain" | "findCreatedSince">;
  organizations: Pick<
    OrganizationApi,
    "listMembers" | "findInviteFacts" | "findPendingInvitesForEmail" | "banEmailDomains"
  >;
  accountSuspensions: Pick<
    AccountSuspensionApi,
    "suspend" | "previewSuspension" | "findSuspensionBases"
  >;
  billing: Pick<BillingApi, "getOrganizationBillingFacts">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
};

const fails = async (): Promise<never> => {
  throw new Error("the peer is down");
};

/** Sam, an hour old and alone in an unpaid organization: every read answers, unless overridden. */
function peersOf(): Peers {
  return {
    users: {
      findById: async () => SAM as never,
      findAccountsOnDomain: async () => [],
      findCreatedSince: async () => [SAM as never],
    },
    organizations: {
      listMembers: async () => ({ totalCount: 1 }) as never,
      findInviteFacts: async () => [],
      findPendingInvitesForEmail: async () => [],
      banEmailDomains: fails,
    },
    accountSuspensions: {
      suspend: fails,
      previewSuspension: async () =>
        ({
          accounts: [
            {
              userId: SAM.id,
              outcome: "previewed",
              preview: {
                ownOrganizations: [{ organizationId: ORG, organizationName: "ACME" }],
                sharedOrganizations: [],
              },
            },
          ],
        }) as never,
      findSuspensionBases: async () => [
        { userId: SAM.id, basis: "none", liftUnfinished: false, suspension: "none" },
      ],
    },
    billing: {
      getOrganizationBillingFacts: async () =>
        ({ current: null, subscriptionsByState: [] }) as never,
    },
    entitlements: { getActivePlan: async () => ({ free: true }) as never },
  };
}

async function refusalOf({ peers }: { peers: Peers }): Promise<string | null> {
  const lease = StaffAccessLeaseService.create({
    ...peers,
    requests: createApiFixture({}),
    events: createApiFixture({}),
    requesters: createApiFixture({}),
    refusals: createApiFixture({}),
    now: () => AT,
  });
  const page = await lease.recentSignups({ input: {}, at: AT });
  return page.items[0]?.leaseRefusal ?? null;
}

describe("StaffAccessLeaseService guard reads", () => {
  /** @scenario "A lease refuses an account in an organization with another member" */
  it("lets Sam through when every read answers, and counts members other than Sam", async () => {
    expect(await refusalOf({ peers: peersOf() })).toBeNull();
    const peers = peersOf();
    peers.organizations.listMembers = async () => ({ totalCount: 2 }) as never;
    expect(await refusalOf({ peers })).toBe("staff_lease_account_shared");
  });

  /** @scenario "A lease refuses an account in an organization with any subscription" */
  it("counts a current subscription and any subscription in any state as paying", async () => {
    for (const facts of [
      { current: {}, subscriptionsByState: [] },
      { current: null, subscriptionsByState: [{ state: "CANCELLED", count: 1 }] },
    ]) {
      const peers = peersOf();
      peers.billing.getOrganizationBillingFacts = async () => facts as never;
      expect(await refusalOf({ peers }), JSON.stringify(facts)).toBe("staff_lease_account_paying");
    }
  });

  it("refuses Sam with the guard's code when any read fails", async () => {
    const cases: [string, (peers: Peers) => void][] = [
      ["staff_lease_account_not_recent", (p) => void (p.users.findById = fails)],
      ["staff_lease_account_shared", (p) => void (p.accountSuspensions.previewSuspension = fails)],
      ["staff_lease_account_shared", (p) => void (p.organizations.listMembers = fails)],
      ["staff_lease_account_shared", (p) => void (p.organizations.findInviteFacts = fails)],
      [
        "staff_lease_account_shared",
        (p) => void (p.organizations.findPendingInvitesForEmail = fails),
      ],
      ["staff_lease_account_paying", (p) => void (p.billing.getOrganizationBillingFacts = fails)],
      ["staff_lease_account_paying", (p) => void (p.entitlements.getActivePlan = fails)],
      [
        "staff_lease_account_suspended_before",
        (p) => void (p.accountSuspensions.findSuspensionBases = fails),
      ],
      ["staff_lease_account_domain_in_use", (p) => void (p.users.findAccountsOnDomain = fails)],
    ];
    for (const [code, breakRead] of cases) {
      const peers = peersOf();
      breakRead(peers);
      expect(await refusalOf({ peers }), String(breakRead)).toBe(code);
    }
  });

  /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
  it("reads the accounts on the widest domain a ban could name, once per domain", async () => {
    const peers = peersOf();
    const read: string[] = [];
    const tom = { ...SAM, id: "user_tom", email: "tom@eu.acme.example" };
    peers.users.findCreatedSince = async () => [SAM as never, tom as never];
    peers.users.findById = async ({ id }) => (id === tom.id ? tom : SAM) as never;
    peers.users.findAccountsOnDomain = async ({ domain }) => {
      read.push(domain);
      return [];
    };
    expect(await refusalOf({ peers })).toBeNull();
    expect(read).toEqual(["acme.example"]);
  });
});

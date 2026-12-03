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

async function firstSignupOf({ peers }: { peers: Peers }) {
  const lease = StaffAccessLeaseService.create({
    ...peers,
    requests: createApiFixture({}),
    events: createApiFixture({}),
    requesters: createApiFixture({}),
    refusals: createApiFixture({}),
    now: () => AT,
  });
  const page = await lease.recentSignups({ input: {}, at: AT });
  return page.items[0];
}

async function refusalOf({ peers }: { peers: Peers }): Promise<string | null> {
  return (await firstSignupOf({ peers }))?.leaseRefusal ?? null;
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

  it("shows other members as unknown, not none, when the members read fails", async () => {
    const peers = peersOf();
    peers.organizations.listMembers = fails;

    const signup = await firstSignupOf({ peers });

    expect(signup?.leaseRefusal).toBe("staff_lease_account_shared");
    expect(signup?.organizations.items).toEqual([
      { organizationId: ORG, name: "ACME", otherMembers: null },
    ]);
  });

  /** @scenario "The agent reads recent sign-ups with what a lease may do to each" */
  it("shows the first 10 of 11 organizations and says the rest were cut", async () => {
    const peers = peersOf();
    const owned = Array.from({ length: 11 }, (_, index) => ({
      organizationId: `org_${String(index).padStart(2, "0")}`,
      organizationName: `ACME ${index}`,
    }));
    peers.accountSuspensions.previewSuspension = async () =>
      ({
        accounts: [
          {
            userId: SAM.id,
            outcome: "previewed",
            preview: { ownOrganizations: owned, sharedOrganizations: [] },
          },
        ],
      }) as never;

    const signup = await firstSignupOf({ peers });

    expect(signup?.organizations).toMatchObject({ total: 11, truncated: true, nextCursor: null });
    expect(signup?.organizations.items.map(({ organizationId }) => organizationId)).toEqual(
      owned.slice(0, 10).map(({ organizationId }) => organizationId),
    );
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

const LEASE_ROW = {
  id: "staffrequest_lease",
  requesterId: "staffrequester_1",
  ownerUserId: "user_olivia",
  reason: "Review new sign-ups",
  scopes: ["ops:lease"],
  status: "redeemed",
  revokedAt: null,
  accessExpiresAt: AT.add({ hours: 4 }),
} as never;
const SESSION = { kind: "ops", requestId: "staffrequest_lease", ipAddress: "203.0.113.7" } as never;

/** A live lease whose writes are recorded; `afterGuard` runs between the guard and the write. */
function leaseOver({ peers, afterGuard }: { peers: Peers; afterGuard?: () => void }) {
  const suspended: Parameters<Peers["accountSuspensions"]["suspend"]>[0][] = [];
  let live = true;
  const findSuspensionBases = peers.accountSuspensions.findSuspensionBases;
  peers.accountSuspensions.findSuspensionBases = async (input) => {
    const bases = await findSuspensionBases(input);
    afterGuard?.();
    return bases;
  };
  peers.accountSuspensions.suspend = async (input) => {
    suspended.push(input);
    if (input.userIds[0] === "user_fails") throw new Error("the suspension store is down");
    return {
      outcomes: input.userIds.map((userId) => ({ userId, outcome: "suspended" })),
    } as never;
  };
  const lease = StaffAccessLeaseService.create({
    ...peers,
    requests: {
      findById: async () => [live ? LEASE_ROW : { ...(LEASE_ROW as object), revokedAt: AT }],
    } as never,
    events: { createWithinCap: async () => true, finish: async () => undefined } as never,
    requesters: { findByIds: async () => [{ name: "Laptop agent" }] } as never,
    refusals: { markWritten: () => undefined } as never,
    now: () => AT,
  });
  return { lease, suspended, revoke: () => void (live = false) };
}

describe("StaffAccessLeaseService writes", () => {
  /** @scenario "A lease never suspends again an account a person lifted" */
  it("signs each write with the basis the guard read, so a lift after the read refuses it", async () => {
    const { lease, suspended } = leaseOver({ peers: peersOf() });

    await lease.suspendAccounts({ session: SESSION, row: LEASE_ROW, userIds: [SAM.id] });

    expect(suspended).toHaveLength(1);
    expect(suspended[0]?.signedBases).toEqual([
      { userId: SAM.id, basis: "none", liftUnfinished: false },
    ]);
  });

  /** @scenario "A revoke during a call stops the rest of the call" */
  it("reads the lease again after the guard, so a revoke during the guard stops the write", async () => {
    let revoke = () => undefined as void;
    const harness = leaseOver({ peers: peersOf(), afterGuard: () => revoke() });
    revoke = harness.revoke;

    const result = await harness.lease.suspendAccounts({
      session: SESSION,
      row: LEASE_ROW,
      userIds: [SAM.id],
    });

    expect(harness.suspended).toEqual([]);
    expect(result.outcomes).toMatchObject([{ userId: SAM.id, code: "staff_access_revoked" }]);
  });

  /** @scenario "A refused account does not stop the others in the call" */
  it("answers every target when one write fails, keeping the ones already written", async () => {
    const peers = peersOf();
    peers.users.findById = async ({ id }) => ({ ...SAM, id }) as never;
    peers.accountSuspensions.previewSuspension = async ({ userIds }) =>
      ({
        accounts: userIds.map((userId) => ({
          userId,
          outcome: "previewed",
          preview: { ownOrganizations: [], sharedOrganizations: [] },
        })),
      }) as never;
    peers.accountSuspensions.findSuspensionBases = async ({ userIds }) =>
      userIds.map((userId) => ({
        userId,
        basis: "none",
        liftUnfinished: false,
        suspension: "none" as const,
      }));
    const { lease } = leaseOver({ peers });

    const result = await lease.suspendAccounts({
      session: SESSION,
      row: LEASE_ROW,
      userIds: [SAM.id, "user_fails", "user_tom"],
    });

    expect(result.outcomes.map(({ userId, outcome }) => [userId, outcome])).toEqual([
      [SAM.id, "suspended"],
      ["user_fails", "refused"],
      ["user_tom", "suspended"],
    ]);
    expect(result.outcomes[1]).toMatchObject({ code: "staff_lease_target_failed" });
  });
});

describe("StaffAccessLeaseService signups.recent", () => {
  /** @scenario "The agent reads recent sign-ups with what a lease may do to each" */
  it("says its last page is cut when the window held more accounts than one read", async () => {
    const peers = peersOf();
    const many = Array.from({ length: 500 }, (_, index) => ({
      ...SAM,
      id: `user_${String(index).padStart(3, "0")}`,
    }));
    peers.users.findCreatedSince = async () => many as never;
    const lease = StaffAccessLeaseService.create({
      ...peers,
      requests: createApiFixture({}),
      events: createApiFixture({}),
      requesters: createApiFixture({}),
      refusals: createApiFixture({}),
      now: () => AT,
    });

    let page = await lease.recentSignups({ input: { limit: 50 }, at: AT });
    while (page.nextCursor) {
      page = await lease.recentSignups({ input: { limit: 50, cursor: page.nextCursor }, at: AT });
    }

    expect(page.truncated).toBe(true);
  });
});

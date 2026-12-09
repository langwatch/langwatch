import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  accountLeaseVerdict,
  domainLeaseVerdict,
  domainPeerVerdict,
  guardedDomainOf,
  leaseCapOf,
  type LeaseAccountFacts,
} from "../staff-access-lease.rules.ts";
import { pendingRequestRow } from "../staff-access.rules.ts";

const at = Temporal.Instant.from("2026-11-02T10:00:00Z");
const hoursAgo = (hours: number) => at.subtract({ hours });

const ownOrganization = {
  organizationId: "org_sam",
  otherMembers: 0,
  pendingInvites: 0,
  subscriptions: 0,
  planFree: true,
};
const sam: LeaseAccountFacts = {
  createdAt: hoursAgo(1),
  suspension: "none",
  organizations: [ownOrganization],
  invitedElsewhere: false,
  emailDomain: { accounts: [], more: false },
};

describe("accountLeaseVerdict", () => {
  it("lets a lease suspend a new, unpaid, sole-member account never suspended before", () => {
    expect(accountLeaseVerdict({ facts: sam, at })).toBe("allowed");
    expect(accountLeaseVerdict({ facts: { ...sam, organizations: [] }, at })).toBe("allowed");
  });

  /** @scenario "A lease refuses an account older than 48 hours" */
  it("refuses an account older than 48 hours, or unknown", () => {
    expect(accountLeaseVerdict({ facts: { ...sam, createdAt: hoursAgo(49) }, at })).toBe(
      "staff_lease_account_not_recent",
    );
    expect(accountLeaseVerdict({ facts: { ...sam, createdAt: hoursAgo(48) }, at })).toBe("allowed");
    expect(accountLeaseVerdict({ facts: { ...sam, createdAt: null }, at })).toBe(
      "staff_lease_account_not_recent",
    );
  });

  /** @scenario "A lease refuses an account in an organization with another member" */
  it("refuses an account in an organization with any other member, or members it could not read", () => {
    const shared = { ...ownOrganization, otherMembers: 1 };
    expect(accountLeaseVerdict({ facts: { ...sam, organizations: [shared] }, at })).toBe(
      "staff_lease_account_shared",
    );
    expect(accountLeaseVerdict({ facts: { ...sam, organizations: null }, at })).toBe(
      "staff_lease_account_shared",
    );
  });

  /** @scenario "A lease refuses an account whose organization has a pending invite" */
  it("refuses an account whose organization has a pending invite", () => {
    const inviting = { ...ownOrganization, pendingInvites: 1 };
    expect(accountLeaseVerdict({ facts: { ...sam, organizations: [inviting] }, at })).toBe(
      "staff_lease_account_shared",
    );
    for (const invitedElsewhere of [true, null]) {
      expect(accountLeaseVerdict({ facts: { ...sam, invitedElsewhere }, at })).toBe(
        "staff_lease_account_shared",
      );
    }
  });

  /** @scenario "A lease refuses an account on a domain an established team uses" */
  it("refuses an account whose email domain a lease could not ban, and skips mail providers", () => {
    const colleague = { createdAt: hoursAgo(72), verdict: "allowed" };
    expect(
      accountLeaseVerdict({
        facts: { ...sam, emailDomain: { accounts: [colleague], more: false } },
        at,
      }),
    ).toBe("staff_lease_account_domain_in_use");
    expect(accountLeaseVerdict({ facts: { ...sam, emailDomain: "unknown" }, at })).toBe(
      "staff_lease_account_domain_in_use",
    );
    expect(accountLeaseVerdict({ facts: { ...sam, emailDomain: "mail_provider" }, at })).toBe(
      "allowed",
    );
  });

  /** @scenario "A lease refuses an account in an organization with any subscription" */
  it("refuses any subscription, a plan that is not free, and billing or a plan that cannot answer", () => {
    for (const organization of [
      { ...ownOrganization, subscriptions: 1 },
      { ...ownOrganization, planFree: false },
      { ...ownOrganization, subscriptions: null },
      { ...ownOrganization, planFree: null },
    ]) {
      expect(
        accountLeaseVerdict({ facts: { ...sam, organizations: [organization] }, at }),
        JSON.stringify(organization),
      ).toBe("staff_lease_account_paying");
    }
  });

  /** @scenario "A lease never suspends again an account a person lifted" */
  it("refuses an account suspended now or suspended and lifted", () => {
    for (const suspension of ["open", "lifted"] as const) {
      expect(accountLeaseVerdict({ facts: { ...sam, suspension }, at })).toBe(
        "staff_lease_account_suspended_before",
      );
    }
  });
});

describe("domainLeaseVerdict", () => {
  const fresh = { createdAt: hoursAgo(2), verdict: "allowed" };

  it("lets a lease ban a domain only new, sole, unpaid accounts use", () => {
    expect(domainLeaseVerdict({ accounts: [fresh, fresh], more: false, at })).toBe("allowed");
    expect(domainLeaseVerdict({ accounts: [], more: false, at })).toBe("allowed");
  });

  /** @scenario "A lease refuses a domain an established account uses" */
  it("refuses a domain an account older than 48 hours uses", () => {
    expect(
      domainLeaseVerdict({
        accounts: [fresh, { createdAt: hoursAgo(49), verdict: "allowed" }],
        more: false,
        at,
      }),
    ).toBe("staff_lease_domain_established");
  });

  /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
  it("refuses a domain more than 25 accounts use", () => {
    expect(domainLeaseVerdict({ accounts: [fresh], more: true, at })).toBe(
      "staff_lease_domain_established",
    );
  });

  /** @scenario "A lease refuses a domain a paying or shared organization's account uses" */
  it("refuses a domain whose account the account guard would refuse as shared, paying or unknown", () => {
    for (const verdict of [
      "staff_lease_account_paying",
      "staff_lease_account_shared",
      "account_suspension_operator",
    ]) {
      expect(
        domainLeaseVerdict({
          accounts: [fresh, { createdAt: hoursAgo(1), verdict }],
          more: false,
          at,
        }),
        verdict,
      ).toBe("staff_lease_domain_in_use");
    }
  });
});

describe("domainPeerVerdict", () => {
  /** @scenario "A lease suspends a domain's new accounts one by one, then bans the domain" */
  it("counts a domain's account suspended now as unused, and one a person lifted as in use", () => {
    expect(domainPeerVerdict({ facts: { ...sam, suspension: "open" }, at })).toBe("allowed");
    expect(domainPeerVerdict({ facts: { ...sam, suspension: "lifted" }, at })).toBe(
      "staff_lease_account_suspended_before",
    );
    const paying = { ...ownOrganization, subscriptions: 1 };
    expect(
      domainPeerVerdict({ facts: { ...sam, suspension: "open", organizations: [paying] }, at }),
    ).toBe("staff_lease_account_paying");
  });
});

describe("guardedDomainOf", () => {
  const bannable = (domain: string) => domain.includes(".") && domain !== "co.uk";

  /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
  it("widens a domain to its parents while a ban could still name them", () => {
    expect(guardedDomainOf({ domain: "eu.acme.example", bannable })).toBe("acme.example");
    expect(guardedDomainOf({ domain: "acme.example", bannable })).toBe("acme.example");
    expect(guardedDomainOf({ domain: "mail.acme.co.uk", bannable })).toBe("acme.co.uk");
  });
});

describe("leaseCapOf", () => {
  /** @scenario "A lease stops at its hourly cap" */
  it("caps a lease at 30 accounts and 12 domains an hour", () => {
    expect(leaseCapOf({ kind: "accounts" })).toBe(30);
    expect(leaseCapOf({ kind: "domains" })).toBe(12);
  });
});

describe("a pending lease request", () => {
  /** @scenario "A lease request is approved alone and names no target" */
  it("asks for 60 minutes when no length is named, and carries no length on other scopes", () => {
    const base = {
      id: "staffrequest_1",
      requesterId: "requester_1",
      ownerUserId: "user_olivia",
      functions: [],
      organization: null,
      counterpart: null,
      ipAddress: "203.0.113.7",
      at,
    };
    const body = { reason: "r", codeChallenge: "c".repeat(43), machine: "laptop" };
    expect(
      pendingRequestRow({ ...base, body: { ...body, scopes: ["ops:lease"] } }).leaseMinutes,
    ).toBe(60);
    expect(
      pendingRequestRow({ ...base, body: { ...body, scopes: ["ops:lease"], leaseMinutes: 240 } })
        .leaseMinutes,
    ).toBe(240);
    expect(
      pendingRequestRow({ ...base, body: { ...body, scopes: ["ops:read"] } }).leaseMinutes,
    ).toBeNull();
  });
});

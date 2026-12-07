import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  approvalChallengeOf,
  mintToken,
  parseToken,
  secretMatches,
  shownStatus,
  typedNameRequired,
} from "../staff-access.rules.ts";

const fields = {
  requestId: "staffrequest_1",
  scopes: ["org:support", "org:content"],
  functions: ["org.snapshot", "org.api_keys"],
  organizationId: "org_acme",
  organizationName: "ACME",
  counterpartOrganizationId: null,
  counterpartOrganizationName: null,
  copyGrant: [] as string[],
  subjectUserIds: [] as string[],
  subjectBases: [] as {
    userId: string;
    basis: string;
    liftUnfinished: boolean;
    suspension: "none" | "open" | "lifted";
  }[],
  bannedDomains: [] as string[],
  plusAddressDomains: [] as string[],
  plusAddressChange: null as "allow" | "remove" | null,
  leaseMinutes: null as number | null,
  featureFlagRule: null as {
    flagKey: string;
    enabled: boolean;
    organizationIds: readonly string[];
  } | null,
  reason: "fix the evaluator",
  machine: "laptop",
  requestIp: "203.0.113.7",
  codeChallenge: "c".repeat(43),
  spendApproved: false,
  expiresAt: "2026-11-02T10:10:00.000Z",
};

describe("approvalChallengeOf", () => {
  /** @scenario "The passkey signs the lease length" */
  it("signs a lease's length and leaves every other request's hash as it was", () => {
    const lease = { ...fields, scopes: ["ops:lease"], functions: [], leaseMinutes: 240 };
    expect(approvalChallengeOf(lease)).not.toBe(
      approvalChallengeOf({ ...lease, leaseMinutes: 60 }),
    );
    expect(approvalChallengeOf(fields)).toBe("wl2btGn5GmJe5bEOW8fAB_I28W4i2aTrvacfskXIknQ");
  });

  /** @scenario "The passkey signs the flag, the value and every organization" */
  it("signs the flag, the value and every organization, in any order, and leaves other hashes unchanged", () => {
    const featureFlagRule = {
      flagKey: "release_pii_redaction_model_free",
      enabled: true,
      organizationIds: ["org_acme", "org_globex"],
    };
    const rule = {
      ...fields,
      scopes: ["platform:feature-flag-rule"],
      functions: [],
      featureFlagRule,
    };
    const signed = approvalChallengeOf(rule);
    expect(
      approvalChallengeOf({
        ...rule,
        featureFlagRule: { ...featureFlagRule, organizationIds: ["org_globex", "org_acme"] },
      }),
    ).toBe(signed);
    for (const other of [
      { ...featureFlagRule, flagKey: "release_pii_redaction_model_enabled" },
      { ...featureFlagRule, enabled: false },
      { ...featureFlagRule, organizationIds: ["org_acme"] },
      { ...featureFlagRule, organizationIds: ["org_acme", "org_globex", "org_initech"] },
    ]) {
      expect(approvalChallengeOf({ ...rule, featureFlagRule: other })).not.toBe(signed);
    }
    expect(approvalChallengeOf({ ...fields, featureFlagRule: null })).toBe(
      approvalChallengeOf(fields),
    );
  });

  /** @scenario "The passkey signs the change and every domain" */
  it("signs the change and every plus-address domain, in any order, and leaves other hashes unchanged", () => {
    const plus = {
      ...fields,
      scopes: ["signup:allow-plus-domain"],
      functions: [],
      organizationId: null,
      organizationName: null,
      plusAddressDomains: ["a.example", "b.example"],
      plusAddressChange: "allow" as const,
    };
    const signed = approvalChallengeOf(plus);

    expect(approvalChallengeOf({ ...plus, plusAddressChange: "remove" })).not.toBe(signed);
    for (const plusAddressDomains of [
      ["a.example"],
      ["a.example", "b.example", "c.example"],
      ["a.example", "c.example"],
    ]) {
      expect(approvalChallengeOf({ ...plus, plusAddressDomains })).not.toBe(signed);
    }
    expect(approvalChallengeOf({ ...plus, plusAddressDomains: ["b.example", "a.example"] })).toBe(
      signed,
    );
    expect(approvalChallengeOf(fields)).toBe("wl2btGn5GmJe5bEOW8fAB_I28W4i2aTrvacfskXIknQ");
  });

  /** @scenario "The passkey signs every domain to ban" */
  it("signs every domain a ban-domain request names, in any order, and leaves other hashes unchanged", () => {
    const ban = {
      ...fields,
      scopes: ["signup:ban-domain"],
      bannedDomains: ["a.example", "b.example"],
    };
    const signed = approvalChallengeOf(ban);
    expect(approvalChallengeOf({ ...ban, bannedDomains: ["b.example", "a.example"] })).toBe(signed);
    for (const bannedDomains of [
      ["a.example", "c.example"],
      ["a.example"],
      ["a.example", "b.example", "c.example"],
    ]) {
      expect(approvalChallengeOf({ ...ban, bannedDomains })).not.toBe(signed);
    }
    expect(approvalChallengeOf({ ...fields, bannedDomains: [] })).toBe(approvalChallengeOf(fields));
  });

  /** @scenario "The passkey signs every person to suspend" */
  it("signs every person a suspend request names, in any order, and leaves other hashes unchanged", () => {
    const suspend = {
      ...fields,
      scopes: ["account:suspend"],
      subjectUserIds: ["user_sam", "user_tom"],
    };
    const signed = approvalChallengeOf(suspend);
    expect(approvalChallengeOf({ ...suspend, subjectUserIds: ["user_tom", "user_sam"] })).toBe(
      signed,
    );
    for (const subjectUserIds of [
      ["user_sam", "user_ravi"],
      ["user_sam"],
      ["user_sam", "user_tom", "user_ravi"],
    ]) {
      expect(approvalChallengeOf({ ...suspend, subjectUserIds })).not.toBe(signed);
    }
    expect(approvalChallengeOf({ ...fields, subjectUserIds: [] })).toBe(
      approvalChallengeOf(fields),
    );
  });

  /** @scenario "The passkey signs each person's suspension as it is when they sign" */
  it("signs each person's basis and an unfinished lift, in any order", () => {
    const sam = {
      userId: "user_sam",
      basis: "suspension_a:open",
      liftUnfinished: false,
      suspension: "open" as const,
    };
    const tom = {
      userId: "user_tom",
      basis: "none",
      liftUnfinished: false,
      suspension: "none" as const,
    };
    const suspend = {
      ...fields,
      scopes: ["account:suspend"],
      subjectUserIds: ["user_sam", "user_tom"],
      subjectBases: [sam, tom],
    };
    const signed = approvalChallengeOf(suspend);
    expect(approvalChallengeOf({ ...suspend, subjectBases: [tom, sam] })).toBe(signed);
    for (const changed of [
      { ...sam, basis: "suspension_a:lifted" },
      { ...sam, basis: "suspension_b:open" },
      { ...sam, liftUnfinished: true },
    ]) {
      expect(approvalChallengeOf({ ...suspend, subjectBases: [changed, tom] })).not.toBe(signed);
    }
  });

  it("is the same for the same fields in any scope order", () => {
    expect(approvalChallengeOf(fields)).toBe(
      approvalChallengeOf({ ...fields, scopes: ["org:content", "org:support"] }),
    );
  });

  /** @scenario "The passkey signs the list of functions" */
  it("is the same for the functions in any order, and differs for another list", () => {
    const base = approvalChallengeOf(fields);
    expect(approvalChallengeOf({ ...fields, functions: ["org.api_keys", "org.snapshot"] })).toBe(
      base,
    );
    expect(approvalChallengeOf({ ...fields, functions: ["org.snapshot"] })).not.toBe(base);
  });

  it("changes with the spend tick and with any shown field", () => {
    const base = approvalChallengeOf(fields);
    expect(approvalChallengeOf({ ...fields, spendApproved: true })).not.toBe(base);
    expect(approvalChallengeOf({ ...fields, reason: "other" })).not.toBe(base);
    expect(approvalChallengeOf({ ...fields, requestIp: null })).not.toBe(base);
  });

  /** @scenario "The approval page shows the other organization and the target grant" */
  it("signs a copy side's other organization and the target grant", () => {
    const copy = {
      ...fields,
      scopes: ["copy:target"],
      counterpartOrganizationId: "org_globex",
      counterpartOrganizationName: "Globex",
      copyGrant: ["project:create", "datasets:create"],
    };
    const base = approvalChallengeOf(copy);

    expect(approvalChallengeOf({ ...copy, counterpartOrganizationId: "org_initech" })).not.toBe(
      base,
    );
    expect(approvalChallengeOf({ ...copy, copyGrant: ["project:create"] })).not.toBe(base);
    expect(approvalChallengeOf({ ...copy, copyGrant: ["datasets:create", "project:create"] })).toBe(
      base,
    );
  });
});

describe("typedNameRequired", () => {
  it("asks for content always and for support only with spend", () => {
    expect(typedNameRequired({ scopes: ["org:content"], spendApproved: false })).toBe(true);
    expect(typedNameRequired({ scopes: ["org:support"], spendApproved: false })).toBe(true);
    expect(typedNameRequired({ scopes: ["org:support"], spendApproved: true })).toBe(true);
    expect(typedNameRequired({ scopes: ["org:metadata"], spendApproved: false })).toBe(false);
  });
});

describe("tokens", () => {
  it("parses what it mints and matches only the right secret", () => {
    const minted = mintToken("lwsr_");
    const parsed = parseToken({ token: minted.token, prefix: "lwsr_" });

    expect(parsed?.lookupId).toBe(minted.lookupId);
    expect(secretMatches({ secret: parsed?.secret ?? "", hashed: minted.hashedSecret })).toBe(true);
    expect(secretMatches({ secret: "wrong", hashed: minted.hashedSecret })).toBe(false);
    expect(parseToken({ token: minted.token, prefix: "lwsa_" })).toBeUndefined();
    expect(parseToken({ token: "lwsr_nosecret", prefix: "lwsr_" })).toBeUndefined();
  });
});

describe("shownStatus", () => {
  const at = Temporal.Instant.from("2026-11-02T10:30:00Z");
  const expiresAt = Temporal.Instant.from("2026-11-02T10:10:00Z");

  it("reads an undecided request past its window as expired", () => {
    expect(shownStatus({ status: "pending", expiresAt, accessExpiresAt: null, at })).toBe(
      "expired",
    );
    expect(shownStatus({ status: "denied", expiresAt, accessExpiresAt: null, at })).toBe("denied");
  });

  it("reads a redeemed session past its hour as expired", () => {
    const accessExpiresAt = Temporal.Instant.from("2026-11-02T10:20:00Z");
    expect(shownStatus({ status: "redeemed", expiresAt, accessExpiresAt, at })).toBe("expired");
    expect(
      shownStatus({
        status: "redeemed",
        expiresAt,
        accessExpiresAt: Temporal.Instant.from("2026-11-02T11:00:00Z"),
        at,
      }),
    ).toBe("redeemed");
  });
});

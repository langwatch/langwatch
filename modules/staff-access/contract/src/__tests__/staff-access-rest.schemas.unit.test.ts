import { describe, expect, it } from "vitest";

import {
  STAFF_ACCESS_COPY_KINDS,
  staffAccessCopyBodySchema,
  staffAccessRedeemBodySchema,
  staffAccessRequestBodySchema,
} from "../staff-access-rest.schemas.ts";

const challenge = "A".repeat(43);
const request = {
  scopes: ["org:metadata"],
  organization: "acme",
  reason: "Check ACME usage counts",
  codeChallenge: challenge,
  codeChallengeMethod: "S256",
  machine: "laptop",
  functions: ["org.snapshot"],
};

describe("staffAccessRequestBodySchema", () => {
  it("accepts an organization scope that names its organization", () => {
    expect(staffAccessRequestBodySchema.validate(request)).toBe(true);
  });

  it("refuses an organization scope without an organization", () => {
    const { organization: _organization, ...withoutOrganization } = request;
    const result = staffAccessRequestBodySchema.safeParse(withoutOrganization);
    expect(result.error?.issues[0]?.path).toEqual(["organization"]);
  });

  it("refuses ops:read naming an organization", () => {
    const result = staffAccessRequestBodySchema.safeParse({ ...request, scopes: ["ops:read"] });
    expect(result.error?.issues[0]?.path).toEqual(["organization"]);
  });

  it("refuses a repeated scope", () => {
    const result = staffAccessRequestBodySchema.safeParse({
      ...request,
      scopes: ["org:metadata", "org:metadata"],
    });
    expect(result.error?.issues[0]?.path).toEqual(["scopes"]);
  });

  it("refuses org:metadata alone naming no function", () => {
    const { functions: _functions, ...withoutFunctions } = request;
    const result = staffAccessRequestBodySchema.safeParse(withoutFunctions);
    expect(result.error?.issues[0]?.path).toEqual(["functions"]);
  });

  it("accepts org:support naming no function", () => {
    const { functions: _functions, ...withoutFunctions } = request;
    expect(
      staffAccessRequestBodySchema.validate({ ...withoutFunctions, scopes: ["org:support"] }),
    ).toBe(true);
  });

  it("refuses a plain challenge method and unknown fields", () => {
    expect(
      staffAccessRequestBodySchema.validate({ ...request, codeChallengeMethod: "plain" }),
    ).toBe(false);
    expect(staffAccessRequestBodySchema.validate({ ...request, spend: true })).toBe(false);
  });
});

describe("staffAccessRedeemBodySchema", () => {
  it("accepts a 43 to 128 character verifier and refuses a shorter one", () => {
    expect(staffAccessRedeemBodySchema.validate({ codeVerifier: "a".repeat(43) })).toBe(true);
    expect(staffAccessRedeemBodySchema.validate({ codeVerifier: "a".repeat(42) })).toBe(false);
  });
});

describe("copy requests", () => {
  const side = { ...request, scopes: ["copy:source"], counterpartOrganization: "globex" };

  /** @scenario "A copy side is approved alone and names the other organization" */
  it("accepts a copy side naming both organizations and refuses any other shape", () => {
    expect(staffAccessRequestBodySchema.validate(side)).toBe(true);
    expect(staffAccessRequestBodySchema.validate({ ...side, scopes: ["copy:target"] })).toBe(true);
    const { counterpartOrganization: _other, ...withoutOther } = side;
    expect(staffAccessRequestBodySchema.validate(withoutOther)).toBe(false);
    expect(
      staffAccessRequestBodySchema.validate({ ...side, scopes: ["copy:source", "org:content"] }),
    ).toBe(false);
    expect(
      staffAccessRequestBodySchema.validate({ ...side, counterpartOrganization: "acme" }),
    ).toBe(false);
    expect(
      staffAccessRequestBodySchema.validate({ ...request, counterpartOrganization: "globex" }),
    ).toBe(false);
  });
});

describe("the organization copy allowlist", () => {
  /** @scenario "The copy allowlist names only setup kinds" */
  it("names projects, evaluators, monitors, prompts and datasets and nothing sensitive", () => {
    expect([...STAFF_ACCESS_COPY_KINDS]).toEqual([
      "project",
      "evaluator",
      "monitor",
      "prompt",
      "dataset",
    ]);
    const sensitive =
      /secret|key|provider|member|role|sso|billing|subscription|licen[cs]e|usage|user|grant/i;
    expect(STAFF_ACCESS_COPY_KINDS.filter((kind) => sensitive.test(kind))).toEqual([]);
  });

  it("refuses a copy body with unknown fields", () => {
    expect(staffAccessCopyBodySchema.validate({ sourceOpsToken: "lwsa_x", dryRun: true })).toBe(
      true,
    );
    expect(staffAccessCopyBodySchema.validate({ sourceOpsToken: "lwsa_x", kinds: ["user"] })).toBe(
      false,
    );
  });
});

describe("an account:suspend request", () => {
  const { organization: _organization, functions: _functions, ...base } = request;
  const suspend = { ...base, scopes: ["account:suspend"], subjectUserIds: ["user_sam"] };
  const people = (count: number) => Array.from({ length: count }, (_, i) => `user_${i}`);

  /** @scenario "A suspend request names one to 25 people and no organization" */
  it("names one to 25 different people and nothing else", () => {
    expect(staffAccessRequestBodySchema.validate(suspend)).toBe(true);
    expect(
      staffAccessRequestBodySchema.validate({
        ...suspend,
        subjectUserIds: ["user_sam", "user_tom", "user_ravi"],
      }),
    ).toBe(true);
    const { subjectUserIds: _subjects, ...withoutPerson } = suspend;
    for (const invalid of [
      withoutPerson,
      { ...suspend, subjectUserIds: [] },
      { ...suspend, subjectUserIds: people(26) },
      { ...suspend, subjectUserIds: ["user_sam", "user_sam"] },
      { ...suspend, organization: "acme" },
      { ...suspend, functions: ["org.snapshot"] },
      { ...suspend, scopes: ["account:suspend", "ops:read"] },
    ]) {
      expect(staffAccessRequestBodySchema.validate(invalid), JSON.stringify(invalid)).toBe(false);
    }
  });

  /** @scenario "A suspend request names one to 25 people and no organization" */
  it("refuses any other scope naming a person", () => {
    expect(
      staffAccessRequestBodySchema.validate({ ...request, subjectUserIds: ["user_sam"] }),
    ).toBe(false);
    expect(
      staffAccessRequestBodySchema.validate({
        ...base,
        scopes: ["ops:read"],
        subjectUserIds: ["u"],
      }),
    ).toBe(false);
  });
});

describe("a signup:ban-domain request", () => {
  const { organization: _organization, functions: _functions, ...base } = request;
  const ban = { ...base, scopes: ["signup:ban-domain"], bannedDomains: ["spam-one.example"] };
  const domains = (count: number) => Array.from({ length: count }, (_, i) => `d${i}.example`);

  /** @scenario "A ban-domain request names one to 25 domains and nothing else" */
  it("names one to 25 different domains and nothing else", () => {
    expect(staffAccessRequestBodySchema.validate(ban)).toBe(true);
    expect(staffAccessRequestBodySchema.validate({ ...ban, bannedDomains: domains(3) })).toBe(true);
    expect(staffAccessRequestBodySchema.validate({ ...ban, bannedDomains: domains(25) })).toBe(
      true,
    );
    const { bannedDomains: _domains, ...withoutDomain } = ban;
    for (const invalid of [
      withoutDomain,
      { ...ban, bannedDomains: [] },
      { ...ban, bannedDomains: domains(26) },
      { ...ban, bannedDomains: ["a.example", "A.example"] },
      { ...ban, organization: "acme" },
      { ...ban, functions: ["org.snapshot"] },
      { ...ban, subjectUserIds: ["user_sam"] },
      { ...ban, scopes: ["signup:ban-domain", "ops:read"] },
    ]) {
      expect(staffAccessRequestBodySchema.validate(invalid), JSON.stringify(invalid)).toBe(false);
    }
  });

  /** @scenario "A ban-domain request names one to 25 domains and nothing else" */
  it("refuses any other scope naming a domain", () => {
    expect(
      staffAccessRequestBodySchema.validate({ ...request, bannedDomains: ["a.example"] }),
    ).toBe(false);
    expect(
      staffAccessRequestBodySchema.validate({
        ...base,
        scopes: ["account:suspend"],
        subjectUserIds: ["user_sam"],
        bannedDomains: ["a.example"],
      }),
    ).toBe(false);
  });
});

describe("a signup:allow-plus-domain request", () => {
  const { organization: _organization, functions: _functions, ...base } = request;
  const plus = {
    ...base,
    scopes: ["signup:allow-plus-domain"],
    plusAddressChange: "allow",
    plusAddressDomains: ["acme-labs.example"],
  };
  const domains = (count: number) => Array.from({ length: count }, (_, i) => `d${i}.example`);

  /** @scenario "A plus-address request names the change and one to 25 domains and nothing else" */
  it("names the change and one to 25 different domains and nothing else", () => {
    expect(staffAccessRequestBodySchema.validate(plus)).toBe(true);
    expect(
      staffAccessRequestBodySchema.validate({
        ...plus,
        plusAddressChange: "remove",
        plusAddressDomains: domains(3),
      }),
    ).toBe(true);
    expect(
      staffAccessRequestBodySchema.validate({ ...plus, plusAddressDomains: domains(25) }),
    ).toBe(true);
    const { plusAddressChange: _change, ...withoutChange } = plus;
    const { plusAddressDomains: _domains, ...withoutDomain } = plus;
    for (const invalid of [
      withoutChange,
      withoutDomain,
      { ...plus, plusAddressChange: "ban" },
      { ...plus, plusAddressDomains: [] },
      { ...plus, plusAddressDomains: domains(26) },
      { ...plus, plusAddressDomains: ["a.example", "A.example"] },
      { ...plus, organization: "acme" },
      { ...plus, functions: ["signup.plus_address_domains"] },
      { ...plus, bannedDomains: ["a.example"] },
      { ...plus, scopes: ["signup:allow-plus-domain", "ops:read"] },
    ]) {
      expect(staffAccessRequestBodySchema.validate(invalid), JSON.stringify(invalid)).toBe(false);
    }
    const ban = { ...base, scopes: ["signup:ban-domain"], bannedDomains: ["a.example"] };
    for (const otherScope of [
      { ...request, plusAddressDomains: ["a.example"] },
      { ...request, plusAddressChange: "allow" },
      { ...ban, plusAddressDomains: ["a.example"], plusAddressChange: "allow" },
      { ...base, scopes: ["ops:lease"], plusAddressChange: "remove" },
    ]) {
      expect(staffAccessRequestBodySchema.validate(otherScope), JSON.stringify(otherScope)).toBe(
        false,
      );
    }
  });
});

describe("an ops:lease request", () => {
  const { organization: _organization, functions: _functions, ...base } = request;
  const lease = { ...base, scopes: ["ops:lease"], leaseMinutes: 240 };

  /** @scenario "A lease request is approved alone and names no target" */
  it("is approved alone, names no target and asks for 60 to 480 minutes", () => {
    expect(staffAccessRequestBodySchema.validate(lease)).toBe(true);
    const { leaseMinutes: _minutes, ...withoutLength } = lease;
    expect(staffAccessRequestBodySchema.validate(withoutLength)).toBe(true);
    for (const invalid of [
      { ...lease, scopes: ["ops:lease", "ops:read"] },
      { ...lease, organization: "acme" },
      { ...lease, subjectUserIds: ["user_sam"] },
      { ...lease, bannedDomains: ["a.example"] },
      { ...lease, leaseMinutes: 59 },
      { ...lease, leaseMinutes: 481 },
      { ...lease, leaseMinutes: 90.5 },
    ]) {
      expect(staffAccessRequestBodySchema.validate(invalid), JSON.stringify(invalid)).toBe(false);
    }
  });

  /** @scenario "A lease request is approved alone and names no target" */
  it("refuses a lease length on any other scope", () => {
    expect(staffAccessRequestBodySchema.validate({ ...request, leaseMinutes: 120 })).toBe(false);
    expect(staffAccessRequestBodySchema.parse(request).leaseMinutes).toBeUndefined();
  });
});

describe("a platform:feature-flag-rule request", () => {
  const { organization: _organization, functions: _functions, ...base } = request;
  const featureFlagRule = {
    flagKey: "release_pii_redaction_model_free",
    enabled: true,
    organizationIds: ["org_acme", "org_globex"],
  };
  const rule = { ...base, scopes: ["platform:feature-flag-rule"], featureFlagRule };
  const organizations = (count: number) => Array.from({ length: count }, (_, i) => `org_${i}`);

  /** @scenario "A feature flag request names one rule and nothing else" */
  it("names one rule for one to 50 different organizations and nothing else", () => {
    expect(staffAccessRequestBodySchema.validate(rule)).toBe(true);
    expect(
      staffAccessRequestBodySchema.validate({
        ...rule,
        featureFlagRule: { ...featureFlagRule, enabled: false, organizationIds: organizations(50) },
      }),
    ).toBe(true);
    const { featureFlagRule: _rule, ...withoutRule } = rule;
    for (const invalid of [
      withoutRule,
      { ...rule, featureFlagRule: { ...featureFlagRule, organizationIds: [] } },
      { ...rule, featureFlagRule: { ...featureFlagRule, organizationIds: ["org_a", "org_a"] } },
      { ...rule, featureFlagRule: { ...featureFlagRule, flagKey: "" } },
      { ...rule, organization: "acme" },
      { ...rule, functions: ["org.snapshot"] },
      { ...rule, scopes: ["platform:feature-flag-rule", "ops:read"] },
    ]) {
      expect(staffAccessRequestBodySchema.validate(invalid), JSON.stringify(invalid)).toBe(false);
    }
  });

  /** @scenario "A feature flag request names one rule and nothing else" */
  it("refuses any other scope naming a rule", () => {
    expect(staffAccessRequestBodySchema.validate({ ...request, featureFlagRule })).toBe(false);
    expect(
      staffAccessRequestBodySchema.validate({ ...base, scopes: ["ops:read"], featureFlagRule }),
    ).toBe(false);
  });

  /** @scenario "A request naming more organizations than the cap is refused before anyone is asked" */
  it("refuses 51 organizations", () => {
    expect(
      staffAccessRequestBodySchema.validate({
        ...rule,
        featureFlagRule: { ...featureFlagRule, organizationIds: organizations(51) },
      }),
    ).toBe(false);
  });
});

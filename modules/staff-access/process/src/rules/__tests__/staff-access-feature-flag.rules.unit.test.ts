import { describe, expect, it } from "vitest";

import { isProductFeatureFlag, withOrganizationRules } from "../staff-access-feature-flag.rules.ts";

describe("withOrganizationRules", () => {
  describe("given a percentage rule, a rule for Initech and a rule turning ACME off", () => {
    const rules = [
      { match: { percentageRollout: 20 }, enabled: true },
      { match: { organizationId: "org_initech" }, enabled: true },
      { match: { organizationId: "org_acme" }, enabled: false },
      { match: { organizationId: "org_acme", projectId: "project_a" }, enabled: false },
    ];

    /** @scenario "The rule is added first and the flag's other rules are kept" */
    it("puts one rule per named organization first and keeps every other rule in order", () => {
      expect(
        withOrganizationRules({
          rules,
          organizationIds: ["org_acme", "org_globex"],
          enabled: true,
        }),
      ).toEqual([
        { match: { organizationId: "org_acme" }, enabled: true },
        { match: { organizationId: "org_globex" }, enabled: true },
        { match: { percentageRollout: 20 }, enabled: true },
        { match: { organizationId: "org_initech" }, enabled: true },
        { match: { organizationId: "org_acme", projectId: "project_a" }, enabled: false },
      ]);
    });
  });
});

describe("isProductFeatureFlag", () => {
  it("accepts a registered product flag", () => {
    expect(isProductFeatureFlag("release_pii_redaction_model_free")).toBe(true);
  });

  it("refuses an unknown key and a system flag", () => {
    expect(isProductFeatureFlag("release_no_such_flag")).toBe(false);
    expect(isProductFeatureFlag("ops_agent_access_enabled")).toBe(false);
  });
});

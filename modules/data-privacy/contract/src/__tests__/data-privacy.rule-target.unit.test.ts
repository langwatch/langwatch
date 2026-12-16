/**
 * The rule targets the page and the REST API accept: personal-only only where the cascade reads
 * one, and no field the target does not name.
 * Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import { describe, expect, it } from "vitest";

import {
  dataPrivacyRestPutRuleSchema,
  dataPrivacyRestRuleTargetSchema,
} from "../data-privacy.rest.ts";
import {
  dataPrivacyOrganizationScopeTargetInputSchema,
  dataPrivacyScopeTargetInputSchema,
} from "../data-privacy.trpc.ts";

const TIERS = [
  { scopeType: "ORGANIZATION", accepted: true },
  { scopeType: "DEPARTMENT", accepted: true },
  { scopeType: "TEAM", accepted: false },
  { scopeType: "PROJECT", accepted: false },
] as const;

/** Each target schema with the anchor fields it needs beside the scope. */
const TARGETS = [
  {
    name: "the project page",
    schema: dataPrivacyScopeTargetInputSchema,
    extra: { projectId: "p" },
  },
  {
    name: "the organization page",
    schema: dataPrivacyOrganizationScopeTargetInputSchema,
    extra: { organizationId: "o" },
  },
  { name: "the API's DELETE", schema: dataPrivacyRestRuleTargetSchema, extra: {} },
  { name: "the API's PUT", schema: dataPrivacyRestPutRuleSchema, extra: { config: {} } },
];

describe("a rule target marked personal-only", () => {
  /** @scenario "A personal-only rule target is accepted only at the organization and department" */
  it("is accepted at the organization and a department and refused at a team or project", () => {
    for (const target of TARGETS) {
      for (const tier of TIERS) {
        const parsed = target.schema.safeParse({
          ...target.extra,
          scope: { scopeType: tier.scopeType, scopeId: "scope-1" },
          personalOnly: true,
        });

        expect({ target: target.name, tier: tier.scopeType, ok: parsed.success }).toEqual({
          target: target.name,
          tier: tier.scopeType,
          ok: tier.accepted,
        });
      }
    }
  });

  /** @scenario "A personal-only rule target is accepted only at the organization and department" */
  it("accepts a shared rule at every tier", () => {
    for (const target of TARGETS) {
      for (const tier of TIERS) {
        const parsed = target.schema.safeParse({
          ...target.extra,
          scope: { scopeType: tier.scopeType, scopeId: "scope-1" },
          personalOnly: false,
        });

        expect(parsed.success).toBe(true);
      }
    }
  });

  /** @scenario "A personal-only rule target is accepted only at the organization and department" */
  it("refuses a field the target does not name, in the scope or beside it", () => {
    for (const target of TARGETS) {
      const nested = target.schema.safeParse({
        ...target.extra,
        scope: { scopeType: "ORGANIZATION", scopeId: "o", personalOnly: true },
        personalOnly: false,
      });
      const beside = target.schema.safeParse({
        ...target.extra,
        scope: { scopeType: "ORGANIZATION", scopeId: "o" },
        personalOnly: false,
        personal: true,
      });

      expect(nested.success).toBe(false);
      expect(beside.success).toBe(false);
    }
  });
});

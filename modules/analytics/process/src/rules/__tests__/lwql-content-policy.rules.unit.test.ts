/**
 * The restricted gate follows both the system prompt and the attributes hidden from the reader.
 * @see ../lwql-content-policy.rules.ts
 */
import {
  EMPTY_AUDIENCE,
  isContentVisibleToPublic,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { beyondInputAndOutput, restrictionsOf } from "../lwql-content-policy.rules.ts";

const ADMINS_ONLY = {
  disposition: "restrict" as const,
  audience: { ...EMPTY_AUDIENCE, admins: true },
};
const TIER_RULE = { pattern: "customer.tier", ...ADMINS_ONLY };

function policyRestricting({
  categories = {},
  customAttributes = [],
}: {
  categories?: Partial<ResolvedDataPrivacy["categories"]>;
  customAttributes?: ResolvedDataPrivacy["customAttributes"];
}): ResolvedDataPrivacy {
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories, ...categories },
    customAttributes,
  };
}

const publicView = (policy: ResolvedDataPrivacy) =>
  beyondInputAndOutput({ policy, canSee: isContentVisibleToPublic });

describe("beyondInputAndOutput", () => {
  describe("when the policy restricts nothing", () => {
    it("shows tool calls and everything restricted, and names no hidden attribute", () => {
      expect(publicView(policyRestricting({}))).toEqual({
        contentCategories: { tools: { canSee: true }, restricted: { canSee: true } },
      });
    });
  });

  describe("when only tool calls are restricted", () => {
    it("hides tool calls alone", () => {
      expect(publicView(policyRestricting({ categories: { tools: ADMINS_ONLY } }))).toEqual({
        contentCategories: { tools: { canSee: false }, restricted: { canSee: true } },
      });
    });
  });

  describe("when only the system prompt is restricted", () => {
    it("closes the restricted gate without naming an attribute", () => {
      expect(publicView(policyRestricting({ categories: { system: ADMINS_ONLY } }))).toEqual({
        contentCategories: { tools: { canSee: true }, restricted: { canSee: false } },
      });
    });
  });

  describe("when a custom attribute is restricted", () => {
    const policy = policyRestricting({ customAttributes: [TIER_RULE] });

    it("closes the restricted gate and names the attribute", () => {
      const view = publicView(policy);

      expect(view.contentCategories?.restricted).toEqual({ canSee: false });
      expect(view.hiddenAttributes).toContain("customer.tier");
    });

    it("hides nothing from a reader its audience admits", () => {
      expect(beyondInputAndOutput({ policy, canSee: () => true })).toEqual({
        contentCategories: { tools: { canSee: true }, restricted: { canSee: true } },
      });
    });
  });
});

describe("restrictionsOf", () => {
  it("lists every content category and each restricted attribute, not a dropped one", () => {
    const dropped = { ...TIER_RULE, pattern: "never.stored", disposition: "drop" as const };
    const policy = policyRestricting({ customAttributes: [TIER_RULE, dropped] });
    const { input, output, system, tools } = policy.categories;

    expect(restrictionsOf(policy)).toEqual([input, output, system, tools, TIER_RULE]);
  });
});

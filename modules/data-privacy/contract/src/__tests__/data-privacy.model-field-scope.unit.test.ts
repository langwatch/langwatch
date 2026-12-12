/** Spec: modules/data-privacy/specs/pii-model-field-scope.feature */
import { describe, expect, it } from "vitest";

import { resolveDataPrivacy } from "../data-privacy.resolution.ts";
import { type DataPrivacyScopeFacts, dataPrivacyConfigSchema } from "../data-privacy.ts";

const facts: DataPrivacyScopeFacts = {
  organizationId: "acme",
  teamId: "platform",
  projectId: "web-app",
  departmentId: null,
  isPersonal: false,
};

describe("dataPrivacyConfigSchema model field rule", () => {
  describe("when the level is strict or custom", () => {
    it("accepts fields and skipped categories", () => {
      for (const pii of [
        { level: "strict", fields: ["user_name"], skipCategories: ["system"] },
        { level: "custom", entities: ["PERSON"], fields: ["counterparty"] },
      ]) {
        expect(dataPrivacyConfigSchema.validate({ pii })).toBe(true);
      }
    });
  });

  describe("when the level is essential or disabled", () => {
    /** @scenario "Fields and skipped categories need a level that reaches the model" */
    it("refuses fields and skipped categories", () => {
      for (const pii of [
        { level: "essential", fields: ["user_name"] },
        { level: "disabled", skipCategories: ["system"] },
      ]) {
        expect(dataPrivacyConfigSchema.validate({ pii })).toBe(false);
      }
    });
  });

  describe("when a field is blank or a category is unknown", () => {
    it("refuses the rule", () => {
      expect(dataPrivacyConfigSchema.validate({ pii: { level: "strict", fields: ["  "] } })).toBe(
        false,
      );
      expect(
        dataPrivacyConfigSchema.validate({ pii: { level: "strict", skipCategories: ["memory"] } }),
      ).toBe(false);
    });
  });
});

describe("resolveDataPrivacy model field rule", () => {
  describe("when a project rule lists fields under an organization rule that lists none", () => {
    /** @scenario "The nearest rule's fields apply, and a fold keeps only what every project keeps" */
    it("applies the project rule's fields and skipped categories", () => {
      const resolved = resolveDataPrivacy({
        rows: [
          {
            scopeType: "ORGANIZATION",
            scopeId: "acme",
            personalOnly: false,
            config: { pii: { level: "strict" } },
          },
          {
            scopeType: "PROJECT",
            scopeId: "web-app",
            personalOnly: false,
            config: {
              pii: {
                level: "strict",
                fields: ["user_name", "user_name"],
                skipCategories: ["system"],
              },
            },
          },
        ],
        facts,
      });

      expect(resolved.pii.fields).toEqual(["user_name"]);
      expect(resolved.pii.skipCategories).toEqual(["system"]);
    });
  });

  describe("when no rule lists fields", () => {
    it("resolves no field rule", () => {
      const resolved = resolveDataPrivacy({ rows: [], facts });
      expect(resolved.pii.fields).toBeUndefined();
      expect(resolved.pii.skipCategories).toBeUndefined();
    });
  });
});

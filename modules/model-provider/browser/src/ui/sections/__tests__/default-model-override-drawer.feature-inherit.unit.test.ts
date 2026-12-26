/**
 * @vitest-environment jsdom
 * A feature row's Inherit entry shows the model the feature runs on after saving.
 * Spec: specs/model-providers/model-default-config-cascade.feature
 */
import { describe, expect, it } from "vitest";

import { featureInheritOption } from "../default-model-override-drawer.tsx";

const ROLE_INHERIT = { model: "openai/gpt-6-luna", label: "Inherit (from organization)" };

describe("featureInheritOption", () => {
  describe("given the new config keeps a New prompt model at its project and picks DEFAULT", () => {
    /** @scenario "A feature model the new config keeps at its scope wins over the role picked in it" */
    it("shows the kept feature model, which beats the role at the same scope", () => {
      const option = featureInheritOption({
        roleLevelOverride: "openai/gpt-6-astra-pro",
        inheritedForFeature: {
          model: "openai/gpt-6-sol",
          source: "feature_override",
          scope: "project",
        },
        roleInherit: ROLE_INHERIT,
        pickedTier: "project",
      });

      expect(option).toEqual({ model: "openai/gpt-6-sol", label: "Inherit (from project)" });
    });
  });

  describe("given the feature model comes from a wider scope and DEFAULT is picked here", () => {
    it("shows the role picked in this config, which wins at the nearer scope", () => {
      const option = featureInheritOption({
        roleLevelOverride: "openai/gpt-6-astra-pro",
        inheritedForFeature: {
          model: "openai/gpt-6-sol",
          source: "feature_override",
          scope: "organization",
        },
        roleInherit: ROLE_INHERIT,
        pickedTier: "project",
      });

      expect(option).toEqual({
        model: "openai/gpt-6-astra-pro",
        label: "Inherit (role default in this config)",
      });
    });
  });

  describe("given the kept entry is the role's own model, not the feature's", () => {
    it("shows the role picked in this config, which replaces it", () => {
      const option = featureInheritOption({
        roleLevelOverride: "openai/gpt-6-astra-pro",
        inheritedForFeature: {
          model: "openai/gpt-6-astra",
          source: "role_default",
          scope: "project",
        },
        roleInherit: ROLE_INHERIT,
        pickedTier: "project",
      });

      expect(option.model).toBe("openai/gpt-6-astra-pro");
    });
  });
});

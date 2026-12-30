import { describe, expect, it } from "vitest";

import { FEATURE_FLAG_REGISTRY } from "../feature-flag-registry.ts";
import { UnknownFeatureFlagError } from "../feature-flag.errors.ts";
import type { FeatureFlagDefinition } from "../feature-flag.ts";
import { FRONTEND_FEATURE_FLAGS } from "../frontend-feature-flags.ts";

/**
 * Frontend-exposed flags that are SYSTEM on purpose: internal levers, most of them
 * operator-store-only, that happen to gate a product surface. See feature-flag.ts's own
 * comments on each key.
 */
const FRONTEND_SYSTEM_FLAGS = [
  "release_langy_enabled",
  "release_langy_ui_actions",
  "release_langy_team_enabled",
  "ops_agent_access_enabled",
];

function definitionOf(key: string): FeatureFlagDefinition | "unregistered" {
  try {
    return FEATURE_FLAG_REGISTRY.getDefinition(key);
  } catch (error) {
    if (error instanceof UnknownFeatureFlagError) return "unregistered";
    throw error;
  }
}

describe("frontend feature flags", () => {
  describe("when a flag is exposed to the frontend via tRPC", () => {
    /** @scenario "a flag the web UI can read is registered, so operators keep the lever" */
    it("resolves to a registry definition so operators can target it per organization", () => {
      const unregistered = FRONTEND_FEATURE_FLAGS.filter(
        (key) => definitionOf(key) === "unregistered",
      );

      expect(unregistered).toEqual([]);
    });
  });

  describe("when a frontend flag resolves to a SYSTEM-scoped definition", () => {
    /** @scenario "a frontend flag classified SYSTEM is declared, not discovered" */
    it("is one the register declares, so the classification stays reviewed", () => {
      const systemScoped = FRONTEND_FEATURE_FLAGS.filter((key) => {
        const definition = definitionOf(key);
        return definition !== "unregistered" && definition.scope === "SYSTEM";
      });

      expect([...systemScoped].toSorted()).toEqual([...FRONTEND_SYSTEM_FLAGS].toSorted());
    });
  });
});

describe("the guided onboarding LangWatch Models card flag", () => {
  it("is a frontend product flag, off by default, that names its dependency", () => {
    const definition = FEATURE_FLAG_REGISTRY.getDefinition("release_onboarding_models_card");

    expect(FRONTEND_FEATURE_FLAGS).toContain("release_onboarding_models_card");
    expect(definition.scope).toBe("PRODUCT");
    expect(definition.defaultValue).toBe(false);
    expect(definition.description).toContain("release_ui_models_enabled");
  });
});

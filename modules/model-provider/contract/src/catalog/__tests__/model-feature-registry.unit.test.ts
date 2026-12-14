import { describe, expect, it } from "vitest";

import {
  allFeatures,
  assertUniqueFeatureKeys,
  type FeatureDescriptor,
  findFeatureByKey,
  featuresByRole,
  UNSET_ROLE_FALLBACK,
  unsetRoleFallbackKeys,
} from "../model-feature-registry.ts";

describe("feature registry", () => {
  /** @scenario featuresByRole returns every declaration for that role */
  it("returns every declaration under a given role", () => {
    const fast = featuresByRole("FAST");
    expect(fast.length).toBeGreaterThanOrEqual(2);
    for (const f of fast) {
      expect(f.role).toBe("FAST");
    }

    const embeddings = featuresByRole("EMBEDDINGS");
    expect(embeddings.length).toBeGreaterThanOrEqual(1);
    for (const f of embeddings) {
      expect(f.role).toBe("EMBEDDINGS");
    }
  });

  it("looks up by key", () => {
    const f = findFeatureByKey("traces.ai_search")[0];
    expect(f?.role).toBe("FAST");
    expect(f?.displayName).toBe("AI search");
  });

  /** @scenario "User-simulator is a DEFAULT-role feature and judge a JUDGE-role feature" */
  it("registers the scenario simulator under DEFAULT and the judge under JUDGE", () => {
    expect(findFeatureByKey("scenarios.user_simulator")[0]?.role).toBe("DEFAULT");
    expect(findFeatureByKey("scenarios.judge")[0]?.role).toBe("JUDGE");
  });

  /** @scenario "The user-simulator surfaces under the Default role expansion" */
  it("surfaces the scenario simulator, not the judge, under the DEFAULT role expansion", () => {
    const defaultKeys = featuresByRole("DEFAULT").map((f) => f.key);
    expect(defaultKeys).toContain("scenarios.user_simulator");
    expect(defaultKeys).not.toContain("scenarios.judge");
  });

  /** @scenario "The scenario judge is the Judge role's feature" */
  it("makes the scenario judge the JUDGE role's one feature, falling back to DEFAULT", () => {
    expect(featuresByRole("JUDGE").map((f) => f.key)).toEqual(["scenarios.judge"]);
    expect(UNSET_ROLE_FALLBACK.JUDGE).toBe("DEFAULT");
  });

  /** @scenario "The Langy role falls back to the Default role when unset" */
  it("makes the LANGY role fall back to DEFAULT", () => {
    expect(UNSET_ROLE_FALLBACK.LANGY).toBe("DEFAULT");
    expect(unsetRoleFallbackKeys("LANGY")).toEqual(["DEFAULT", "prompt.create_default"]);
    expect(unsetRoleFallbackKeys("JUDGE")).toEqual(["DEFAULT"]);
    expect(unsetRoleFallbackKeys("FAST")).toEqual([]);
  });

  describe("given the run-time agent-under-test feature", () => {
    describe("when it is looked up by key", () => {
      /** @scenario "A prompt without a model resolves the agent-under-test default" */
      it("registers it under the DEFAULT role", () => {
        const feature = findFeatureByKey("scenarios.agent_under_test")[0];
        expect(feature, 'feature "scenarios.agent_under_test" must exist').toBeTruthy();
        expect(feature?.role).toBe("DEFAULT");
      });

      it("carries customer-safe copy naming no internal machinery", () => {
        const feature = findFeatureByKey("scenarios.agent_under_test")[0];
        expect(feature?.displayName.length).toBeGreaterThan(0);
        expect(feature?.description.length).toBeGreaterThan(0);

        // Copy rules (dev/docs/best_practices/copywriting.md): no internal
        // service names, no abbreviations, no code-shaped identifiers.
        const copy = `${feature?.displayName} ${feature?.description}`.toLowerCase();
        for (const forbidden of ["prefetch", "adapter", "litellm", "nlpgo", "resolver", "codex"]) {
          expect(copy, `copy must not mention internal term "${forbidden}"`).not.toContain(
            forbidden,
          );
        }
      });
    });
  });

  it("returns undefined for an unknown key", () => {
    expect(findFeatureByKey("not-a-real-key")[0]).toBeUndefined();
  });

  it("guarantees stable keys (snake_case, area-prefixed)", () => {
    for (const f of allFeatures()) {
      expect(f.key).toMatch(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/);
    }
  });

  it("never ships an empty registry", () => {
    expect(allFeatures().length).toBeGreaterThan(0);
  });

  /** @scenario Registering a feature key twice is a build-time failure */
  it("rejects duplicate keys at registration time", () => {
    const features: FeatureDescriptor[] = [
      {
        key: "duplicate.feature",
        role: "DEFAULT",
        displayName: "First",
        description: "",
      },
      {
        key: "duplicate.feature",
        role: "FAST",
        displayName: "Second",
        description: "",
      },
    ];
    expect(() => assertUniqueFeatureKeys(features)).toThrow(/Duplicate feature registry key/);
  });
});

/**
 * Rewrites of stored data to a new retention period are held on LangWatch Cloud until an operator
 * lifts the hold; a self-hosted install runs them at once.
 * @see modules/data-retention/specs/retention-rewrite-hold.feature
 */
import { describe, expect, it } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const FLAG = "ops_stored_retention_rewrites_held";
const DEPLOYMENT = { kind: "system" } as const;

function buildService(env: Record<string, string>) {
  return createFeatureFlagTestService({ config: resolveTestFeatureFlagConfig(env) }).service;
}

describe("ops_stored_retention_rewrites_held", () => {
  describe("given no operator has set the switch", () => {
    /** @scenario "Rewrites are held by default on LangWatch Cloud only" */
    it("resolves on for LangWatch Cloud and off for a self-hosted install", async () => {
      expect(await buildService({ IS_SAAS: "true" }).resolveEnabledState(FLAG, DEPLOYMENT)).toBe(
        "on",
      );
      expect(await buildService({}).resolveEnabledState(FLAG, DEPLOYMENT)).toBe("off");
    });
  });
});

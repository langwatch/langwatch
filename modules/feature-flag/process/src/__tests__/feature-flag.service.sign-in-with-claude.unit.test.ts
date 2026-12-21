/**
 * Sign in with Claude waits on LangWatch Cloud for Anthropic's approval of its OAuth app; a
 * self-hosted install registered its own app and gets Claude once it mounts it.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { FRONTEND_FEATURE_FLAGS } from "@langwatch/feature-flag-contract";
import { describe, expect, it } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const FLAG = "release_sign_in_with_claude";
const DEPLOYMENT = { kind: "system" } as const;

function buildService(env: Record<string, string>) {
  return createFeatureFlagTestService({ config: resolveTestFeatureFlagConfig(env) }).service;
}

describe("release_sign_in_with_claude", () => {
  describe("given no rule and no override", () => {
    /** @scenario "LangWatch Cloud keeps Sign in with Claude off until an operator turns it on" */
    it("resolves off for the whole of LangWatch Cloud", async () => {
      const service = buildService({ IS_SAAS: "true" });

      expect(await service.isEnabled(FLAG, DEPLOYMENT)).toBe(false);
    });

    /** @scenario "LangWatch Cloud keeps Sign in with Claude off until an operator turns it on" */
    it("resolves on for a self-hosted install", async () => {
      const service = buildService({});

      expect(await service.isEnabled(FLAG, DEPLOYMENT)).toBe(true);
    });
  });

  describe("given the operator turns it on through its environment override", () => {
    /** @scenario "LangWatch Cloud keeps Sign in with Claude off until an operator turns it on" */
    it("resolves on for LangWatch Cloud", async () => {
      const service = buildService({ IS_SAAS: "true", RELEASE_SIGN_IN_WITH_CLAUDE: "1" });

      expect(await service.isEnabled(FLAG, DEPLOYMENT)).toBe(true);
    });
  });

  describe("given a signed-in browser", () => {
    /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
    it("may read the flag", () => {
      expect(FRONTEND_FEATURE_FLAGS).toContain(FLAG);
    });
  });
});

/**
 * @vitest-environment node
 * The social methods the rail offers: every mounted one, Claude only once its release flag is on.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { SignInMethodPolicyService } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { OfferedSocialMethodsService } from "../offered-social-methods.service.ts";

function offered({ mounted, released }: { mounted: string[]; released: boolean }) {
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(async () => released);
  const service = OfferedSocialMethodsService.create({
    mounted: () => mounted,
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
  });
  return { service, isEnabled };
}

/** The rail's method set over what the service offers, as identity's router resolves it. */
async function railMethodIds(service: OfferedSocialMethodsService): Promise<string[]> {
  const policy = await SignInMethodPolicyService.create({
    resolveAuthProvider: async () => "auth0",
    federationLicensed: async () => true,
    offersPasskeys: () => false,
    issuesOwnPasswords: () => false,
    selfHosted: () => false,
    offeredSocialMethodIds: () => service.find(),
    heldBackSocialMethodIds: () => service.findHeldBack(),
  }).resolvePolicy();
  return policy.defaultMethods.map((method) => method.id);
}

describe("OfferedSocialMethodsService", () => {
  describe("given Google and Claude mounted and the release flag off", () => {
    /** @scenario "With the flag off, neither the sign-in nor the sign-up rail offers Claude" */
    it("offers Google and not Claude", async () => {
      const { service, isEnabled } = offered({ mounted: ["google", "claude"], released: false });

      expect(await service.find()).toEqual(["google"]);
      expect(isEnabled).toHaveBeenCalledWith("release_sign_in_with_claude", { kind: "system" });
    });

    /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
    it("holds Claude back for the whole deployment, asking with no person in view", async () => {
      const { service, isEnabled } = offered({ mounted: ["google", "claude"], released: false });

      expect(await service.findHeldBack()).toEqual(["claude"]);
      expect(isEnabled.mock.calls.every(([, target]) => target.kind === "system")).toBe(true);
    });

    /** @scenario "With the flag off, neither the sign-in nor the sign-up rail offers Claude" */
    it("leaves Claude off the rail's method set", async () => {
      const { service } = offered({ mounted: ["google", "claude"], released: false });

      expect(await railMethodIds(service)).toEqual(["google"]);
    });
  });

  describe("given the release flag on", () => {
    /** @scenario "With the flag off, neither the sign-in nor the sign-up rail offers Claude" */
    it("offers Claude after Google again", async () => {
      const { service } = offered({ mounted: ["google", "claude"], released: true });

      expect(await service.find()).toEqual(["google", "claude"]);
      expect(await service.findHeldBack()).toEqual([]);
      expect(await railMethodIds(service)).toEqual(["google", "claude"]);
    });
  });

  describe("given Claude not mounted", () => {
    it("never asks the flag", async () => {
      const { service, isEnabled } = offered({ mounted: ["google", "github"], released: false });

      expect(await service.find()).toEqual(["google", "github"]);
      expect(isEnabled).not.toHaveBeenCalled();
    });
  });
});

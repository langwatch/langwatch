/** Spec: specs/security/internal-routes-private-network.feature */
import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { apiOwner } from "../config-owner.ts";

const privateNetworkOnly = (environment: Record<string, string>) =>
  parseProcessConfig({ owners: [apiOwner], environment }).http.internalRoutesPrivateNetworkOnly;

describe("INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY", () => {
  describe("when it is not set", () => {
    /** @scenario "the protection is on by default" */
    it("keeps internal routes to private, unproxied peers", () => {
      expect(privateNetworkOnly({})).toBe(true);
    });
  });

  describe("when the operator sets it to false", () => {
    it("turns the protection off", () => {
      expect(privateNetworkOnly({ INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY: "false" })).toBe(false);
    });
  });
});

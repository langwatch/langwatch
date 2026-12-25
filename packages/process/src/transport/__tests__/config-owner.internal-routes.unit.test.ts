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

const extraNetworks = (environment: Record<string, string>) =>
  parseProcessConfig({ owners: [apiOwner], environment }).http.internalRoutesExtraNetworks;

describe("INTERNAL_ROUTES_EXTRA_NETWORKS", () => {
  describe("when it is not set", () => {
    it("adds no range", () => {
      expect(extraNetworks({})).toEqual([]);
    });
  });

  describe("when it lists CIDR ranges", () => {
    /** @scenario "INTERNAL_ROUTES_EXTRA_NETWORKS admits a pod network outside the private set" */
    it("reads each range", () => {
      expect(
        extraNetworks({ INTERNAL_ROUTES_EXTRA_NETWORKS: "2600:1f18::/32, 35.192.0.0/14" }),
      ).toEqual(["2600:1f18::/32", "35.192.0.0/14"]);
    });
  });

  describe("when an entry is not an address or range", () => {
    it("refuses to start", () => {
      expect(() => extraNetworks({ INTERNAL_ROUTES_EXTRA_NETWORKS: "pods" })).toThrow(
        /not an IPv4\/IPv6 address or CIDR range: pods/,
      );
    });
  });
});

const networks = (environment: Record<string, string>) =>
  parseProcessConfig({ owners: [apiOwner], environment }).http.internalRoutesNetworks;

describe("INTERNAL_ROUTES_NETWORKS", () => {
  describe("when it is not set", () => {
    it("keeps the built-in private set", () => {
      expect(networks({})).toEqual([]);
    });
  });

  describe("when it lists ranges", () => {
    /** @scenario "INTERNAL_ROUTES_NETWORKS limits internal routes to the operator's own ranges" */
    it("reads each range", () => {
      expect(networks({ INTERNAL_ROUTES_NETWORKS: "10.20.0.0/16, 10.21.0.0/16" })).toEqual([
        "10.20.0.0/16",
        "10.21.0.0/16",
      ]);
    });
  });

  describe("when an entry is not an address or range", () => {
    it("refuses to start", () => {
      expect(() => networks({ INTERNAL_ROUTES_NETWORKS: "pods" })).toThrow(
        /not an IPv4\/IPv6 address or CIDR range: pods/,
      );
    });
  });
});

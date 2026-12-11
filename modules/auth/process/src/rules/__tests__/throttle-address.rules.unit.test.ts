import { describe, expect, it } from "vitest";

import { callerKeyOf } from "../auth-caller-key.rules.ts";
import { throttleAddressOf } from "../throttle-address.rules.ts";

describe("throttleAddressOf", () => {
  describe("when two IPv6 callers share their first 64 bits", () => {
    /** @scenario "Addresses in one IPv6 /64 share one budget" */
    it("counts both as the same /64, however each is written", () => {
      const counted = [
        "2001:db8:1234:5678::1",
        "2001:0DB8:1234:5678:ffff:ffff:ffff:ffff",
        "[2001:db8:1234:5678:a:b:c:d]",
        "2001:db8:1234:5678::9%eth0",
      ].map(throttleAddressOf);

      expect(new Set(counted)).toEqual(new Set(["2001:0db8:1234:5678::/64"]));
    });

    it("expands a compressed prefix before cutting it", () => {
      expect(throttleAddressOf("2001:db8::1")).toBe("2001:0db8:0000:0000::/64");
      expect(throttleAddressOf("::1")).toBe("0000:0000:0000:0000::/64");
    });
  });

  describe("when two IPv6 callers differ inside their first 64 bits", () => {
    /** @scenario "IPv6 addresses in different /64 networks keep their own budgets" */
    it("counts each against its own /64", () => {
      expect(throttleAddressOf("2001:db8:1234:5678::1")).not.toBe(
        throttleAddressOf("2001:db8:1234:5679::1"),
      );
    });
  });

  describe("when the caller is an IPv4 address", () => {
    /** @scenario "An IPv4 caller keeps a budget of its own, however it is written" */
    it("counts the address alone, plain or IPv4-mapped", () => {
      expect(throttleAddressOf("203.0.113.7")).toBe("203.0.113.7");
      expect(throttleAddressOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
      expect(throttleAddressOf("::FFFF:cb00:7107")).toBe("203.0.113.7");
      expect(throttleAddressOf("203.0.113.8")).not.toBe(throttleAddressOf("203.0.113.7"));
    });
  });

  describe("when the process resolved no address", () => {
    /** @scenario "A caller the process could not resolve shares the one unknown budget" */
    it("counts every such caller as unknown", () => {
      expect(throttleAddressOf(null)).toBe("unknown");
      expect(throttleAddressOf("unknown")).toBe("unknown");
    });
  });
});

describe("callerKeyOf", () => {
  describe("when a legacy token check comes from IPv6", () => {
    /** @scenario "Addresses in one IPv6 /64 share one budget" */
    it("counts it in its /64's bucket", () => {
      expect(callerKeyOf("2001:db8:1234:5678::1")).toBe(callerKeyOf("2001:db8:1234:5678::2"));
      expect(callerKeyOf(null)).toBe("ip:unknown");
    });
  });
});

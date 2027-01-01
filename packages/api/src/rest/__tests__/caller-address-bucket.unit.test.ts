import { describe, expect, it } from "vitest";

import { callerAddressBucket } from "../caller-address-bucket.ts";

describe("callerAddressBucket", () => {
  describe("when two IPv6 callers share their first 64 bits", () => {
    /** @scenario "Addresses in one IPv6 /64 share one budget" */
    it("counts both as the same /64, however each is written", () => {
      const counted = [
        "2001:db8:1234:5678::1",
        "2001:0DB8:1234:5678:ffff:ffff:ffff:ffff",
        "[2001:db8:1234:5678:a:b:c:d]",
        "2001:db8:1234:5678::9%eth0",
      ].map(callerAddressBucket);

      expect(new Set(counted)).toEqual(new Set(["2001:0db8:1234:5678::/64"]));
    });

    it("expands a compressed prefix before cutting it", () => {
      expect(callerAddressBucket("2001:db8::1")).toBe("2001:0db8:0000:0000::/64");
      expect(callerAddressBucket("::1")).toBe("0000:0000:0000:0000::/64");
    });
  });

  describe("when two IPv6 callers differ inside their first 64 bits", () => {
    /** @scenario "IPv6 addresses in different /64 networks keep their own budgets" */
    it("counts each against its own /64", () => {
      expect(callerAddressBucket("2001:db8:1234:5678::1")).not.toBe(
        callerAddressBucket("2001:db8:1234:5679::1"),
      );
    });
  });

  describe("when the caller is an IPv4 address", () => {
    /** @scenario "An IPv4 caller keeps a budget of its own, however it is written" */
    it("counts the address alone, plain or IPv4-mapped, dotted or hex", () => {
      expect(callerAddressBucket("203.0.113.7")).toBe("203.0.113.7");
      expect(callerAddressBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
      expect(callerAddressBucket("::FFFF:cb00:7107")).toBe("203.0.113.7");
      expect(callerAddressBucket("0:0:0:0:0:ffff:cb00:7107")).toBe("203.0.113.7");
      expect(callerAddressBucket("::ffff:c633:6404")).toBe("198.51.100.4");
      expect(callerAddressBucket("203.0.113.8")).not.toBe(callerAddressBucket("203.0.113.7"));
    });
  });

  describe("when the process resolved no address", () => {
    /** @scenario "A caller the process could not resolve shares the one unknown budget" */
    it("counts every such caller as unknown", () => {
      expect(callerAddressBucket(null)).toBe("unknown");
      expect(callerAddressBucket("unknown")).toBe("unknown");
    });
  });

  describe("when the address does not parse", () => {
    it("keeps it as given, lower-cased", () => {
      expect(callerAddressBucket("Not-An-Address")).toBe("not-an-address");
    });
  });
});

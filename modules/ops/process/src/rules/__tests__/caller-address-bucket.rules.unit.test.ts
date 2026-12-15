import { describe, expect, it } from "vitest";

import { callerAddressBucket } from "../caller-address-bucket.rules.ts";

describe("callerAddressBucket", () => {
  describe("when the caller is on IPv4", () => {
    it("keeps the address itself", () => {
      expect(callerAddressBucket("203.0.113.7")).toBe("203.0.113.7");
    });
  });

  describe("when the caller is on IPv4-mapped IPv6", () => {
    it("counts it as the IPv4 address", () => {
      expect(callerAddressBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
      expect(callerAddressBucket("::FFFF:203.0.113.7")).toBe("203.0.113.7");
    });

    it("counts the hex form as the IPv4 address too", () => {
      expect(callerAddressBucket("::ffff:cb00:7107")).toBe("203.0.113.7");
      expect(callerAddressBucket("0:0:0:0:0:ffff:cb00:7107")).toBe("203.0.113.7");
      expect(callerAddressBucket("::ffff:c633:6404")).toBe("198.51.100.4");
    });
  });

  describe("when the caller is on IPv6", () => {
    it("keeps only the /64 network, however the address is written", () => {
      const bucket = "2001:db8:1:2::/64";
      expect(callerAddressBucket("2001:db8:1:2::1")).toBe(bucket);
      expect(callerAddressBucket("2001:0DB8:0001:0002:abcd:ef01:2345:6789")).toBe(bucket);
      expect(callerAddressBucket("[2001:db8:1:2::ffff]")).toBe(bucket);
      expect(callerAddressBucket("2001:db8:1:2::1%eth0")).toBe(bucket);
    });

    it("tells neighbouring /64 networks apart", () => {
      expect(callerAddressBucket("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    });

    it("expands a compressed prefix", () => {
      expect(callerAddressBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
      expect(callerAddressBucket("::1")).toBe("0:0:0:0::/64");
    });
  });

  describe("when the address does not parse", () => {
    it("keeps it as given", () => {
      expect(callerAddressBucket("not-an-address")).toBe("not-an-address");
    });
  });
});

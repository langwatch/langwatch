/**
 * @see modules/staff-access/specs/staff-access-approval.feature
 */
import { describe, expect, it } from "vitest";

import { customerAuditAddress } from "../staff-access-audit-address.rules.ts";

describe("customerAuditAddress", () => {
  describe("when the address parses", () => {
    /** @scenario "A customer's audit log shows the staff agent's network, not its machine" */
    it("shows an IPv4 address as its /24 and an IPv6 one as its /48", () => {
      expect(
        [
          "203.0.113.7",
          "::ffff:198.51.100.23",
          "::ffff:c633:6417",
          "2001:db8:abcd:12:34::1",
          "2001:0DB8:0:0:0:0:0:1",
          "2001:db8::1",
          "fe80::1%eth0",
          "::1",
        ].map((address) => customerAuditAddress({ address }).ipAddress),
      ).toEqual([
        "203.0.113.0/24",
        "198.51.100.0/24",
        "198.51.100.0/24",
        "2001:db8:abcd::/48",
        "2001:db8:0::/48",
        "2001:db8:0::/48",
        "fe80:0:0::/48",
        "0:0:0::/48",
      ]);
    });
  });

  describe("when the address is absent or does not parse", () => {
    it("shows nothing", () => {
      expect(
        [null, "", "not-an-ip", "203.0.113", "unknown"].map(
          (address) => customerAuditAddress({ address }).ipAddress,
        ),
      ).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });
  });
});

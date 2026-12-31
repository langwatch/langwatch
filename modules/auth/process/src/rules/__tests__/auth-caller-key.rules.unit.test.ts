import { describe, expect, it } from "vitest";

import { callerKeyOf } from "../auth-caller-key.rules.ts";

describe("callerKeyOf", () => {
  describe("when a legacy token check comes from IPv6", () => {
    /** @scenario "Addresses in one IPv6 /64 share one budget" */
    it("counts it in its /64's bucket", () => {
      expect(callerKeyOf("2001:db8:1234:5678::1")).toBe(callerKeyOf("2001:db8:1234:5678::2"));
      expect(callerKeyOf(null)).toBe("ip:unknown");
    });
  });
});

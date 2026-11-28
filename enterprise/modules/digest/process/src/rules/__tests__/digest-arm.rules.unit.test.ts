// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Which version of the weekly digest a person is in (ADR-004): their id's SHA-256, first byte
 * even for simple stats, odd for the feed.
 * @see enterprise/modules/digest/specs/digest.feature
 */
import { describe, expect, it } from "vitest";

import { digestArm } from "../digest-arm.rules.ts";

describe("digestArm()", () => {
  describe("given a person's id", () => {
    /** @scenario "A person always gets the same digest version, and people split about evenly" */
    it("picks simple stats for an even first hash byte, the feed for an odd one", () => {
      // sha256("user-admin") starts 0x40; sha256("user-member") starts 0xa9.
      expect(digestArm({ userId: "user-admin" })).toBe("simple-stats");
      expect(digestArm({ userId: "user-member" })).toBe("feed");
    });

    /** @scenario "A person always gets the same digest version, and people split about evenly" */
    it("gives the same version every time it is asked", () => {
      const first = digestArm({ userId: "user-member" });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect(digestArm({ userId: "user-member" })).toBe(first);
      }
    });
  });

  describe("given two thousand people", () => {
    /** @scenario "A person always gets the same digest version, and people split about evenly" */
    it("puts close to half of them in each version", () => {
      const ids = Array.from({ length: 2_000 }, (_, index) => `user-${index}`);

      const simpleStats = ids.filter((userId) => digestArm({ userId }) === "simple-stats");

      expect(simpleStats.length).toBeGreaterThan(900);
      expect(simpleStats.length).toBeLessThan(1_100);
    });
  });
});

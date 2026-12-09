// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Which organizations the weekly send goes to (ADR-006): none while disarmed, every one when
 * armed with no list, and only the listed ones when armed with a list.
 * @see enterprise/modules/digest/specs/digest.feature
 */
import { describe, expect, it } from "vitest";

import { armedFor } from "../digest-rollout.rules.ts";

const LISTED = "org-langwatch";
const UNLISTED = "org-customer";

describe("armedFor()", () => {
  describe("given the send is disarmed", () => {
    /** @scenario "Nothing is sent while the send is disarmed" */
    it("sends to no organization, listed or not", () => {
      for (const organizationIds of [null, [LISTED]]) {
        const settings = { armed: false, organizationIds };

        expect(armedFor({ settings, organizationId: LISTED })).toBe(false);
        expect(armedFor({ settings, organizationId: UNLISTED })).toBe(false);
      }
    });
  });

  describe("given the send is armed with no list", () => {
    /** @scenario "An organization that was never enrolled is sent to" */
    it("sends to every organization", () => {
      const settings = { armed: true, organizationIds: null };

      expect(armedFor({ settings, organizationId: LISTED })).toBe(true);
      expect(armedFor({ settings, organizationId: UNLISTED })).toBe(true);
    });
  });

  describe("given the send is armed for a list of organizations", () => {
    /** @scenario "Armed for a list of organizations, only those are sent to" */
    it("sends to the listed organizations only", () => {
      const settings = { armed: true, organizationIds: [LISTED, "org-unknown"] };

      expect(armedFor({ settings, organizationId: LISTED })).toBe(true);
      expect(armedFor({ settings, organizationId: UNLISTED })).toBe(false);
    });
  });
});

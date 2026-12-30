// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * Billing reads release flags through a channel binding, not a peer (record §5, ADR-250).
 */
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { describe, expect, it } from "vitest";

import { BillingModule } from "../../app/billing.app.ts";
import { HttpBillingChannels } from "../http/http.billing.channels.ts";

describe("billing's channel tiers", () => {
  describe("when the live tier is built", () => {
    /** @scenario "Billing reads the release flag through a binding, not a peer" */
    it("binds the release flags to feature-flag's API and names no feature-flag peer", () => {
      expect(HttpBillingChannels.binds.flags).toBe(FeatureFlagApi);
      expect(Object.values(BillingModule.dependencies)).not.toContain(FeatureFlagApi);
    });
  });
});

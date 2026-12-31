/**
 * @vitest-environment node
 * A Growth plan that starts without a payment keeps data as a paid start does.
 * @see modules/ops/specs/admin.feature
 */
import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  retentionCategories,
} from "@langwatch/data-retention-contract";
import { describe, expect, it, vi } from "vitest";

import { createDataRetentionTestApp, retentionTestGraph } from "./data-retention.fixture.ts";

const organizationId = retentionTestGraph.organizationId ?? "";

function appWithSenders() {
  const app = createDataRetentionTestApp();
  const record = vi.fn(async () => undefined);
  const sender = (send: () => Promise<void> = async () => undefined) => ({
    send,
    sendBatch: async () => undefined,
    close: async () => undefined,
    waitUntilReady: async () => undefined,
  });
  app.connectRetentionExtensionCommands({
    recordRetentionExtension: sender(record),
    requestStoredRetentionApply: sender(),
    recordRetentionPolicyChange: sender(),
    applyRetentionExtension: sender(),
  });
  return { app, record };
}

describe("given an organization with one rule of its own", () => {
  describe("when its Growth plan is set active by hand", () => {
    /** @scenario "Growth set active by hand keeps data as a paid start does" */
    it("fills the categories without a rule and records the extension once", async () => {
      const { app, record } = appWithSenders();
      await app.setForScope({
        organizationId,
        scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
        category: "traces",
        retentionDays: 63,
      });

      await app.applyGrowthRetention({ organizationId });

      const expected = retentionCategories.map((category) => ({
        category,
        retentionDays: category === "traces" ? 63 : GROWTH_INCLUDED_RETENTION_DAYS,
      }));
      const rules = await app.listOrganizationRules({ organizationId });
      expect(rules.map(({ category, retentionDays }) => ({ category, retentionDays }))).toEqual(
        expect.arrayContaining(expected),
      );
      expect(rules).toHaveLength(expected.length);
      expect(record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ organizationId, retention: expected }),
      );
    });
  });
});

/**
 * The one rule for whether the organization's Dashboards area opens, which the navigation shell
 * and the analytics pages both read from `@langwatch/analytics-client`.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { organizationDashboardsArea, type OrganizationFlagRead } from "@langwatch/analytics-client";
import { describe, expect, it } from "vitest";

const ORGANIZATION_ID = "org-1";

const answered = (isOn: boolean): OrganizationFlagRead => ({
  data: { enabledByOrganizationId: { [ORGANIZATION_ID]: isOn } },
});
const pending: OrganizationFlagRead = {};
const failed: OrganizationFlagRead = { hasFailed: true };

describe("organizationDashboardsArea", () => {
  describe("when the organization has not resolved", () => {
    it("answers loading, not shut, even with the flag answered on", () => {
      expect(
        organizationDashboardsArea({ organizationId: void 0, dashboards: answered(true) }),
      ).toBe("loading");
    });

    it("answers loading with the flag not asked yet", () => {
      expect(organizationDashboardsArea({ organizationId: void 0, dashboards: pending })).toBe(
        "loading",
      );
    });
  });

  describe("when the organization has resolved", () => {
    it("answers loading while the flag is still being read", () => {
      expect(
        organizationDashboardsArea({ organizationId: ORGANIZATION_ID, dashboards: pending }),
      ).toBe("loading");
    });

    it("answers open with Dashboards on for the organization", () => {
      expect(
        organizationDashboardsArea({ organizationId: ORGANIZATION_ID, dashboards: answered(true) }),
      ).toBe("open");
    });

    it("answers closed with Dashboards off", () => {
      expect(
        organizationDashboardsArea({
          organizationId: ORGANIZATION_ID,
          dashboards: answered(false),
        }),
      ).toBe("closed");
    });

    it("reads a flag answered for another organization only as off", () => {
      expect(
        organizationDashboardsArea({
          organizationId: ORGANIZATION_ID,
          dashboards: { data: { enabledByOrganizationId: { "org-2": true } } },
        }),
      ).toBe("closed");
    });

    it("answers failed for a failed read with no answer held", () => {
      expect(
        organizationDashboardsArea({ organizationId: ORGANIZATION_ID, dashboards: failed }),
      ).toBe("failed");
    });

    it("reads a refused read with no answer held as off", () => {
      expect(
        organizationDashboardsArea({
          organizationId: ORGANIZATION_ID,
          dashboards: { ...failed, isRefused: true },
        }),
      ).toBe("closed");
    });

    it("keeps the answer held through a failed refetch", () => {
      expect(
        organizationDashboardsArea({
          organizationId: ORGANIZATION_ID,
          dashboards: { ...answered(true), ...failed },
        }),
      ).toBe("open");
    });
  });
});

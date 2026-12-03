// @vitest-environment jsdom
/**
 * The editor's preview labels like the card: its frame learns whether the draft's own queries
 * declare the reader's zone.
 * @see modules/analytics/specs/dashboard-widget-time-zone.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../use-dashboard-widget-executor.ts", () => ({
  useDashboardWidgetExecutor: () => ({
    executeQuery: vi.fn(),
    runStandalone: vi.fn(),
    params: { timeWindow: { start: 1_000, end: 2_000 }, granularitySeconds: 3600 },
    lastRuns: {},
  }),
}));

vi.mock("../use-dashboard-widget-chart-navigate.ts", () => ({
  useDashboardWidgetChartNavigate: () => vi.fn(),
}));

import { useWidgetPreview } from "../use-widget-preview.ts";

const wrapper = ({ children }: { children: ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

afterEach(cleanup);

describe("given a widget draft in the editor", () => {
  describe("when its queries do or do not declare the reader's zone", () => {
    /** @scenario "TZ16 A widget whose queries do not bind the time zone keeps UTC labels" */
    it.each([
      ["SELECT {dashboard_context_timezone:String} AS zone", true],
      ["SELECT toStartOfDay(OccurredAt) AS day FROM traces", false],
    ])("for %j tells the preview the zone is bound: %s", (sql, isTimezoneBound) => {
      const queries = [{ name: "main", sql }];
      const { result } = renderHook(
        () => useWidgetPreview({ code: "", queries, projectId: "p1", projectSlug: "p" }),
        { wrapper },
      );

      expect(result.current.dashboardContext).toMatchObject({ isTimezoneBound });
    });
  });
});

// @vitest-environment jsdom
/**
 * The editor's preview labels like the card: its frame learns whether the draft's own queries
 * declare the reader's zone, and the draft runs under the zone the frame is given.
 * @see modules/analytics/specs/dashboard-widget-time-zone.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureAnswer } from "@langwatch/browser/testing-transport";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { analyticsApi } from "../../../../behavior/analytics-api.ts";
import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../../testing.tsx";
import { useWidgetPreview } from "../use-widget-preview.ts";

const TIME_WINDOW = { start: 1_000, end: 2_000 };
const ANSWER = {
  columns: [],
  rows: [],
  statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
  diagnostics: [],
  followsTimeWindow: false,
  followsGranularity: false,
};

/** The preview of a one-query draft over the real hooks; only the network is answered here. */
function previewOf(sql: string) {
  const sent: unknown[] = [];
  const answer: UiProcedureAnswer = ({ path, input }) => {
    if (path !== "analytics.lwql.query") throw new Error(`No test answer for ${path}`);
    sent.push(input);
    return Promise.resolve(ANSWER);
  };
  const client = answeringUiTransport(answer);
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AnalyticsTestHarness host={new StubAnalyticsHost()}>
      <analyticsApi.Provider client={client} queryClient={queryClient}>
        {children}
      </analyticsApi.Provider>
    </AnalyticsTestHarness>
  );
  const queries = [{ name: "main", sql }];
  const { result } = renderHook(
    () =>
      useWidgetPreview({
        code: "",
        queries,
        projectId: "proj-1",
        projectSlug: "test-project",
        timeWindow: TIME_WINDOW,
      }),
    { wrapper },
  );

  return { preview: result.current, sent };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("given a widget draft in the editor of a reader in America/Los_Angeles", () => {
  describe("when its queries do or do not declare the reader's zone", () => {
    /** @scenario "TZ16 A widget whose queries do not bind the time zone keeps UTC labels" */
    it.each([
      ["SELECT {dashboard_context_timezone:String} AS zone", true],
      ["SELECT toStartOfDay(OccurredAt) AS day FROM traces", false],
    ])("for %j tells the preview the zone is bound: %s", async (sql, isTimezoneBound) => {
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
        timeZone: "America/Los_Angeles",
      } as Intl.ResolvedDateTimeFormatOptions);
      const { preview, sent } = previewOf(sql);

      await preview.executeQuery({
        queryName: "main",
        params: {},
        signal: new AbortController().signal,
      });

      expect(preview.dashboardContext).toMatchObject({
        timeWindow: TIME_WINDOW,
        timezone: "America/Los_Angeles",
        isTimezoneBound,
      });
      expect(sent).toMatchObject([{ projectId: "proj-1", sql, timeZone: "America/Los_Angeles" }]);
    });
  });
});

/**
 * The rule a dashboard widget pauses its auto-refresh by: memory refusals in a row, three of them,
 * decided by the failure's code alone. @see specs/analytics/dashboard-widget-resilience.feature
 */

import { describe, expect, it } from "vitest";

import {
  nextMemoryRefusals,
  REFRESH_PAUSED_STRIP,
  refreshPausedNote,
  widgetRefreshPaused,
} from "../widget-refresh-pause.ts";

describe("nextMemoryRefusals", () => {
  /** @scenario "Only memory refusals in a row pause a widget" */
  it("adds one for a memory refusal", () => {
    expect(nextMemoryRefusals({ refusals: 2, code: "query_memory_exceeded" })).toBe(3);
  });

  /** @scenario "Only memory refusals in a row pause a widget" */
  it.each([
    ["an answer", null],
    ["a timeout", "query_timeout"],
    ["a scan refusal", "query_scan_limit_exceeded"],
    ["an unnamed failure", "unknown"],
    ["the code in other case", "QUERY_MEMORY_EXCEEDED"],
  ])("starts over on %s", (_name, code) => {
    expect(nextMemoryRefusals({ refusals: 2, code })).toBe(0);
  });
});

describe("widgetRefreshPaused", () => {
  /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
  it("pauses once any read reaches three in a row", () => {
    expect(widgetRefreshPaused({ streaks: [0, 3], refreshing: true })).toBe(true);
    expect(widgetRefreshPaused({ streaks: [2, 2], refreshing: true })).toBe(false);
  });

  /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
  it("never pauses a widget whose dashboard does not refresh on a schedule", () => {
    expect(widgetRefreshPaused({ streaks: [5], refreshing: false })).toBe(false);
  });
});

describe("refreshPausedNote", () => {
  /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
  it("names the memory errors when the failure on show is another one", () => {
    expect(refreshPausedNote({ failureCode: "lwql_object_unreachable" })).toBe(
      REFRESH_PAUSED_STRIP,
    );
    expect(refreshPausedNote({ failureCode: "query_memory_exceeded" })).toBe(
      "Auto-refresh is paused for this widget.",
    );
  });
});

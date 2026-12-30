/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { gatewayUsageTrpc } from "../gateway-usage.trpc.ts";
import {
  limitLangWatchModelsUsageWindow,
  readLangWatchModelsUsageWindow,
  utcDayOf,
} from "../langwatch-models-usage-window.ts";

const input = (fromDay: string, toDay: string) =>
  gatewayUsageTrpc.members.langwatchModels.input.safeParse({
    organizationId: "org-1",
    fromDay,
    toDay,
  });

describe("the Models Usage window", () => {
  /** @scenario The window is whole UTC days, in order, and at most 400 of them */
  it("limits a window to 400 days for the schema and the service alike", () => {
    expect(
      limitLangWatchModelsUsageWindow({ fromDay: "2025-01-01", toDay: "2026-02-04" }).isValid,
    ).toBe(true);
    expect(
      limitLangWatchModelsUsageWindow({ fromDay: "2025-01-01", toDay: "2026-02-05" }).isValid,
    ).toBe(false);
  });

  /** @scenario The window is whole UTC days, in order, and at most 400 of them */
  it("accepts a single day and exactly 400 days", () => {
    expect(input("2026-09-14", "2026-09-14").success).toBe(true);
    expect(input("2025-01-01", "2026-02-04").success).toBe(true);
  });

  /** @scenario The window is whole UTC days, in order, and at most 400 of them */
  it.each([
    ["not a day", "2026-09-14", "tomorrow"],
    ["not a real day", "2026-02-30", "2026-03-02"],
    ["inverted", "2026-09-17", "2026-09-14"],
    ["401 days", "2025-01-01", "2026-02-05"],
  ])("refuses a window that is %s", (_name, fromDay, toDay) => {
    expect(input(fromDay, toDay).success).toBe(false);
  });

  /** @scenario The window is whole UTC days, in order, and at most 400 of them */
  it("covers both ends: the half-open range runs to the start of the day after the last", () => {
    const window = readLangWatchModelsUsageWindow({ fromDay: "2026-09-14", toDay: "2026-09-15" });

    expect(window).toEqual({
      isValid: true,
      fromMs: Temporal.Instant.from("2026-09-14T00:00:00Z").epochMilliseconds,
      toMs: Temporal.Instant.from("2026-09-16T00:00:00Z").epochMilliseconds,
      dayCount: 2,
    });
    expect(utcDayOf(Temporal.Instant.from("2026-09-15T23:59:59.999Z").epochMilliseconds)).toBe(
      "2026-09-15",
    );
  });
});

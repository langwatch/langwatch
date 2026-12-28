/**
 * A project's stable minute of the day, shared by the topic move and a new batch's schedule.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { dailySlotMinuteOf } from "../monitor-daily-slot.ts";

describe("dailySlotMinuteOf", () => {
  it("is the first four bytes of the id's sha256, so stored schedules keep matching", () => {
    for (const projectId of ["project_a", "project_b", "p", "projet_é"]) {
      const digest = createHash("sha256").update(projectId).digest();
      expect(dailySlotMinuteOf(projectId)).toBe(digest.readUInt32BE(0) % 1440);
    }
  });

  /** @scenario "New batches of different projects start at different minutes" */
  it("spreads 2,400 projects over the minutes of the hour", () => {
    const perMinute = Array.from({ length: 60 }, () => 0);
    for (let index = 0; index < 2_400; index++) {
      perMinute[dailySlotMinuteOf(`project_${index.toString(36)}`) % 60]! += 1;
    }
    expect(Math.min(...perMinute)).toBeGreaterThan(0);
    expect(Math.max(...perMinute)).toBeLessThanOrEqual(80);
  });
});

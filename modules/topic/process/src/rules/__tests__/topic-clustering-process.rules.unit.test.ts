/**
 * The project's daily slot, as a cron and as the next instant it fires.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { describe, expect, it } from "vitest";

import { dailySlotCron, nextDailySlot } from "../topic-clustering-process.rules.ts";

describe("dailySlotCron", () => {
  /** @scenario "A project with topics gets an enabled batch-level topic clustering evaluation" */
  it("fires at the UTC minute and hour of the project's next daily slot", () => {
    const afterMs = Date.UTC(2026, 11, 19, 0, 0);
    for (const projectId of ["project_a", "project_b", "project_c", "project_d", "p"]) {
      const [minute, hour, ...rest] = dailySlotCron(projectId).split(" ");
      const slot = new Date(nextDailySlot({ projectId, afterMs }));

      expect(rest).toEqual(["*", "*", "*"]);
      expect(Number(minute)).toBe(slot.getUTCMinutes());
      expect(Number(hour)).toBe(slot.getUTCHours());
    }
  });

  it("gives different projects different slots", () => {
    const crons = ["project_a", "project_b", "project_c", "project_d"].map(dailySlotCron);

    expect(new Set(crons).size).toBeGreaterThan(1);
  });

  /** @scenario "Moved evaluations run spread across the UTC day, not all at once" */
  it("spreads 2,400 projects over every hour of the day, none above twice its share", () => {
    const perHour = Array.from({ length: 24 }, () => 0);
    for (let index = 0; index < 2_400; index++) {
      const [, hour] = dailySlotCron(`project_${index.toString(36)}`).split(" ");
      perHour[Number(hour)]! += 1;
    }

    expect(Math.min(...perHour)).toBeGreaterThan(0);
    expect(Math.max(...perHour)).toBeLessThanOrEqual(200);
  });
});

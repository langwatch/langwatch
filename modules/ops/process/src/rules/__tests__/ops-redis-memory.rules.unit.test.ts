/**
 * @see ../ops-redis-memory.rules.ts
 * @see ../../../../specs/redis-memory-full.feature
 */
import { describe, expect, it } from "vitest";

import { redisMemoryPressure, shouldReportRedisFull } from "../ops-redis-memory.rules.ts";

const MB = 1024 * 1024;

describe("redisMemoryPressure", () => {
  /** @scenario "Redis memory is graded against its ceiling" */
  it("grades used memory against maxmemory", () => {
    const at = (used: number, max = 128 * MB) =>
      redisMemoryPressure({ usedMemoryBytes: used, maxMemoryBytes: max });

    expect(at(50 * MB)).toBe("ok");
    expect(at(110 * MB)).toBe("near");
    expect(at(122 * MB)).toBe("full");
    expect(at(129 * MB)).toBe("full");
    expect(at(500 * MB, 0)).toBe("unbounded");
  });
});

describe("shouldReportRedisFull", () => {
  /** @scenario "A full Redis is logged at error level on entering and while it lasts" */
  it("reports on entering full and then every repeat interval", () => {
    const repeatMs = 5 * 60_000;

    expect(
      shouldReportRedisFull({ pressure: "full", lastReportedAt: null, now: 0, repeatMs }),
    ).toBe(true);
    expect(
      shouldReportRedisFull({ pressure: "full", lastReportedAt: 0, now: 60_000, repeatMs }),
    ).toBe(false);
    expect(
      shouldReportRedisFull({ pressure: "full", lastReportedAt: 0, now: repeatMs, repeatMs }),
    ).toBe(true);
    expect(
      shouldReportRedisFull({ pressure: "near", lastReportedAt: null, now: 0, repeatMs }),
    ).toBe(false);
  });
});

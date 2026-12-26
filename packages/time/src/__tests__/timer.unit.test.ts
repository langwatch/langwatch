import { describe, expect, it } from "vitest";

import { wholeTimerMs } from "../timer.ts";

describe("wholeTimerMs", () => {
  /** @scenario "A time left is handed to a timer in whole milliseconds" */
  it.each([
    [28_000, 28_000],
    [27_998.6, 27_998],
    [0.4, 1],
    [-5, 1],
  ])("reads %s ms as %s", (ms, whole) => {
    expect(wholeTimerMs(ms)).toBe(whole);
  });
});

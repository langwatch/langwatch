/** @see modules/monitor/specs/monitor-pii-switched-on.feature */
import { describe, expect, it } from "vitest";

import { nextTermsReadMs } from "../pii-price-words.ts";

const HOUR = 3_600_000;
const END = Date.UTC(2027, 0, 1);

describe("given a page that shows the terms of PII checks", () => {
  /** @scenario "A page left open reads the terms again when the checks start again" */
  it.each([
    { when: "weeks before the end of the pause", now: END - 30 * 24 * HOUR, reads: HOUR },
    { when: "a minute before it", now: END - 60_000, reads: 61_000 },
    { when: "after it", now: END + HOUR, reads: 1000 },
  ])("reads them again $when", ({ now, reads }) => {
    expect(nextTermsReadMs({ pausedUntil: END, now })).toBe(reads);
  });

  /** @scenario "A page left open reads the terms again when the checks start again" */
  it("reads them once while nothing is paused", () => {
    expect(nextTermsReadMs({ pausedUntil: null, now: END })).toBe(false);
  });
});

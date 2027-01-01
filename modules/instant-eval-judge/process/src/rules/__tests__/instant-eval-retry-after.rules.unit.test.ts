/**
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { describe, expect, it } from "vitest";

import { instantEvalRetryAfterMsOf } from "../instant-eval-retry-after.rules.ts";

const NOW_MS = Date.UTC(2026, 11, 27, 10, 0, 0);

describe("instantEvalRetryAfterMsOf()", () => {
  /** @scenario "A wait named as a date is read as the time left until then" */
  it.each([
    { header: "Sun, 27 Dec 2026 10:00:03 GMT", waitMs: 3_000 },
    { header: "Sun, 27 Dec 2026 09:59:00 GMT", waitMs: 0 },
    { header: "2", waitMs: 2_000 },
    { header: "soon", waitMs: 700 },
    { header: "-1", waitMs: 700 },
    { header: null, waitMs: 700 },
  ])("reads $header as $waitMs ms", ({ header, waitMs }) => {
    expect(instantEvalRetryAfterMsOf({ header, otherwiseMs: 700, nowMs: NOW_MS })).toBe(waitMs);
  });
});

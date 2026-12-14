/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { describe, expect, it } from "vitest";

import { usdAxisText } from "../usage-figures.ts";

describe("usdAxisText", () => {
  /** @scenario A day with no usage is a gap, not a zero */
  it("keeps sub-cent ticks distinct and never reads a non-zero tick as 0", () => {
    const ticks = [0, 0.000006, 0.000012, 0.000018, 0.000024].map((usd) => usdAxisText({ usd }));

    expect(new Set(ticks).size).toBe(ticks.length);
    expect(ticks[0]).toBe("0");
    for (const tick of ticks.slice(1)) expect(Number(tick)).toBeGreaterThan(0);
  });
});

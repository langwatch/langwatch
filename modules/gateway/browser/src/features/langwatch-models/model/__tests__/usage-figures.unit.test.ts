/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { describe, expect, it } from "vitest";

import { usdAxisText, usdText } from "../usage-figures.ts";

describe("usdAxisText", () => {
  // No scenario of its own: the axis labels it shapes are proved whole by the usage page test.
  it("keeps sub-cent ticks distinct and never reads a non-zero tick as 0", () => {
    const ticks = [0, 0.000006, 0.000012, 0.000018, 0.000024].map((usd) => usdAxisText({ usd }));

    expect(new Set(ticks).size).toBe(ticks.length);
    expect(ticks[0]).toBe("0");
    for (const tick of ticks.slice(1)) expect(Number(tick)).toBeGreaterThan(0);
  });
});

describe("usdText", () => {
  /** @scenario A spend below the shown precision does not read as zero */
  it("shows a non-zero spend under the precision as a bound, and zero as zero", () => {
    expect(usdText({ usd: 0.0000001 })).toBe("< 0.000001 USD");
    expect(usdText({ usd: 0 })).toBe("0.00 USD");
    expect(usdText({ usd: 0.62 })).toBe("0.62 USD");
    expect(usdText({ usd: 39.433 })).toBe("39.43 USD");
    expect(usdText({ usd: 1234.567891 })).toBe("1,234.57 USD");
    expect(usdText({ usd: 0.001023 })).toBe("0.001023 USD");
    expect(usdText({ usd: 0.855 })).toBe("0.86 USD");
    expect(usdText({ usd: 0.01 })).toBe("0.01 USD");
    expect(usdText({ usd: 0.001 })).toBe("0.001000 USD");
    expect(usdText({ usd: 0.000023 })).toBe("0.000023 USD");
  });
});

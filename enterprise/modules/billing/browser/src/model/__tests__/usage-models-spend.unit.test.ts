/**
 * @see specs/licensing/usage-page.feature
 */
import { describe, expect, it } from "vitest";

import { modelsMonthWindow, modelsSpendText } from "../usage-models-spend.ts";

describe("modelsMonthWindow", () => {
  it("runs from the first of the UTC month to today, both inclusive", () => {
    expect(modelsMonthWindow({ nowMs: Date.UTC(2026, 11, 23, 23, 59) })).toEqual({
      fromDay: "2026-12-01",
      toDay: "2026-12-23",
    });
  });

  it("is one day on the first of the month", () => {
    expect(modelsMonthWindow({ nowMs: Date.UTC(2027, 0, 1, 0, 0) })).toEqual({
      fromDay: "2027-01-01",
      toDay: "2027-01-01",
    });
  });
});

describe("modelsSpendText", () => {
  it("writes two decimals from a dollar up and for zero", () => {
    expect(modelsSpendText({ usd: 12.5 })).toBe("12.50 USD");
    expect(modelsSpendText({ usd: 0 })).toBe("0.00 USD");
  });

  it("writes up to four decimals from a cent to a dollar, as the Models pages do", () => {
    expect(modelsSpendText({ usd: 0.084 })).toBe("0.084 USD");
    expect(modelsSpendText({ usd: 0.08 })).toBe("0.08 USD");
    expect(modelsSpendText({ usd: 0.0123456 })).toBe("0.0123 USD");
  });

  it("keeps six decimals below a cent so a small spend is not read as nothing", () => {
    expect(modelsSpendText({ usd: 0.004 })).toBe("0.004000 USD");
  });

  it("says less than the smallest unit rather than zero", () => {
    expect(modelsSpendText({ usd: 1e-9 })).toBe("< 0.000001 USD");
  });
});

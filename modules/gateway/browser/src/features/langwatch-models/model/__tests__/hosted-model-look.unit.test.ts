import { describe, expect, it } from "vitest";

import { hostedModelColourToken } from "../hosted-model-look";

describe("hostedModelColourToken", () => {
  it("keeps one colour per unknown name and spreads different names over spare colours", () => {
    const names = ["ledger-a", "ledger-b", "ledger-c", "ledger-d", "ledger-e", "ledger-f"];
    const colours = names.map((id) => hostedModelColourToken({ id }));
    expect(hostedModelColourToken({ id: "ledger-a" })).toBe(colours[0]);
    expect(new Set(colours).size).toBeGreaterThan(1);
    expect(
      colours.every((colour) => !["chart.6", "chart.1", "chart.5", "chart.2"].includes(colour)),
    ).toBe(true);
  });
});

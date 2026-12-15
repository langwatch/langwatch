/**
 * @vitest-environment jsdom
 * A count axis below 5 draws whole-number ticks. Widget code needs the sandbox's Babel, so this
 * draws SeriesChart's y-axis props in Recharts with the catalogue's count formatter (AC214).
 */

import { NUMBERS } from "@langwatch/analytics-catalogue";
import { render } from "@testing-library/react";
import { ComposedChart, Line, XAxis, YAxis } from "recharts";
import { describe, expect, it } from "vitest";

// The stored snippet is what the frame runs; evaluating it is the test.
// oxlint-disable-next-line no-implied-eval
const { count } = new Function(`${NUMBERS}\nreturn { count };`)() as {
  count: (value: unknown) => string;
};

const POINTS = [
  { x: "Mon", n: 1 },
  { x: "Tue", n: 3 },
  { x: "Wed", n: 2 },
];

/** The y-axis tick texts of a count chart drawn with SeriesChart's formatter and decimals rule. */
function yTicks({ format }: { format: (value: unknown) => string }): string[] {
  const { container } = render(
    <ComposedChart width={400} height={200} data={POINTS}>
      <XAxis dataKey="x" />
      <YAxis tickFormatter={format} allowDecimals={format !== count} />
      <Line dataKey="n" isAnimationActive={false} />
    </ComposedChart>,
  );
  // Recharts portals tick labels out of `.recharts-yAxis` into their own layer group.
  const labels = ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value";
  return [...container.querySelectorAll(labels)].map((node) => node.textContent ?? "");
}

describe("given a count chart whose largest value is 3", () => {
  describe("when its y-axis draws with the count formatter", () => {
    /** @scenario "AC214 Count axis whole numbers" */
    it("draws only whole-number ticks", () => {
      const ticks = yTicks({ format: count });

      expect(ticks.length).toBeGreaterThan(1);
      for (const tick of ticks) expect(tick).toMatch(/^\d+$/);
    });
  });

  describe("when the same axis draws with another formatter", () => {
    it("keeps decimal ticks, so the count rule is what removes them", () => {
      const ticks = yTicks({ format: (value) => count(value) });

      expect(ticks.some((tick) => !/^\d+$/.test(tick))).toBe(true);
    });
  });
});

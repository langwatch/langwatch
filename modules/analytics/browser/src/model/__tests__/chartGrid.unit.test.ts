import { describe, expect, it } from "vitest";

import {
  CHART_GRID_COLUMNS,
  CHART_GRID_STACK_BELOW_PX,
  chartGridBottomRow,
  chartGridCardHeightPx,
  chartGridPlacementSchema,
  chartGridStacks,
  fitsChartGridWidth,
  reflowSingleColumnStack,
  stackChartGridPlacements,
} from "../chart-grid";

describe("chartGridBottomRow", () => {
  describe("given cards of different heights", () => {
    it("returns the row just below the card that ends lowest, not the one that starts lowest", () => {
      expect(
        chartGridBottomRow([
          { gridRow: 0, rowSpan: 6 },
          { gridRow: 3, rowSpan: 1 },
        ]),
      ).toBe(6);
    });
  });

  describe("given no cards", () => {
    it("returns row zero", () => {
      expect(chartGridBottomRow([])).toBe(0);
    });
  });
});

describe("chartGridCardHeightPx", () => {
  describe("given a row count", () => {
    it("covers the rows and the gaps between them", () => {
      expect(chartGridCardHeightPx(1)).toBe(100);
      expect(chartGridCardHeightPx(3)).toBe(332);
    });
  });
});

describe("chartGridPlacementSchema", () => {
  describe("when a placement spans the full grid", () => {
    it("accepts it", () => {
      expect(
        chartGridPlacementSchema.validate({
          gridColumn: 0,
          gridRow: 0,
          colSpan: CHART_GRID_COLUMNS,
          rowSpan: 20,
        }),
      ).toBe(true);
    });
  });

  describe("when a placement starts past the last column, spans more than the grid, or is taller than the ceiling", () => {
    it("refuses each", () => {
      const base = { gridColumn: 0, gridRow: 0, colSpan: 1, rowSpan: 1 };
      expect(chartGridPlacementSchema.validate({ ...base, gridColumn: 8 })).toBe(false);
      expect(chartGridPlacementSchema.validate({ ...base, colSpan: 9 })).toBe(false);
      expect(chartGridPlacementSchema.validate({ ...base, rowSpan: 21 })).toBe(false);
      expect(chartGridPlacementSchema.validate({ ...base, colSpan: 1.5 })).toBe(false);
    });
  });
});

describe("fitsChartGridWidth", () => {
  describe("given a card's grid column and column span", () => {
    it("refuses a card that would hang past the right edge even though each field is in range", () => {
      expect(fitsChartGridWidth({ gridColumn: 7, colSpan: 2 })).toBe(false);
      expect(fitsChartGridWidth({ gridColumn: 4, colSpan: 4 })).toBe(true);
    });
  });
});

describe("reflowSingleColumnStack", () => {
  const card = (gridRow: number, colSpan = 4) => ({ gridColumn: 0, gridRow, colSpan, rowSpan: 3 });

  it("lays a left-edge stack of half-width cards out two per row", () => {
    const placed = reflowSingleColumnStack([card(0), card(3), card(6)]);
    expect(placed.map((c) => [c.gridColumn, c.gridRow])).toEqual([
      [0, 0],
      [4, 0],
      [0, 3],
    ]);
  });

  it("leaves a layout with any card off the left edge alone", () => {
    const cards = [card(0), { ...card(3), gridColumn: 2 }];
    expect(reflowSingleColumnStack(cards)).toBe(cards);
  });

  it("leaves a stack with a full-width card alone", () => {
    const cards = [card(0), card(3, 8)];
    expect(reflowSingleColumnStack(cards)).toBe(cards);
  });
});

describe("chartGridStacks", () => {
  /** @scenario "A grid narrower than two minimum-width cards stacks" */
  it("stacks below two 320px cards and their gap, and keeps the layout from there up", () => {
    expect(CHART_GRID_STACK_BELOW_PX).toBe(656);
    expect(chartGridStacks(390)).toBe(true);
    expect(chartGridStacks(655)).toBe(true);
    expect(chartGridStacks(656)).toBe(false);
    expect(chartGridStacks(1440)).toBe(false);
  });
});

describe("stackChartGridPlacements", () => {
  /** @scenario "Stacked cards follow reading order and keep their height" */
  it("runs top to bottom then left to right, full width, each card as tall as before", () => {
    const half = { colSpan: 4 };
    const stacked = stackChartGridPlacements([
      { graphId: "bottom", gridColumn: 0, gridRow: 5, rowSpan: 2, ...half },
      { graphId: "top-right", gridColumn: 4, gridRow: 0, rowSpan: 3, ...half },
      { graphId: "top-left", gridColumn: 0, gridRow: 0, rowSpan: 5, ...half },
    ]);

    expect(stacked).toEqual([
      { graphId: "top-left", gridColumn: 0, gridRow: 0, colSpan: CHART_GRID_COLUMNS, rowSpan: 5 },
      { graphId: "top-right", gridColumn: 0, gridRow: 5, colSpan: CHART_GRID_COLUMNS, rowSpan: 3 },
      { graphId: "bottom", gridColumn: 0, gridRow: 8, colSpan: CHART_GRID_COLUMNS, rowSpan: 2 },
    ]);
  });
});

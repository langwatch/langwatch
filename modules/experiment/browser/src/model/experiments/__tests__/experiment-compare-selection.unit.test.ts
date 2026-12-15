/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import { MAX_COMPARED, toggledSelection } from "../experiment-compare-selection.ts";
import { rowOf, runOf } from "./compare-fixtures.ts";

const rows = Array.from({ length: 7 }, (_, at) => rowOf({ id: `e${at}`, runs: [runOf()] }));

describe("toggledSelection", () => {
  /** @scenario Picking is capped at five experiments */
  it("refuses a sixth and keeps the five", () => {
    const five = rows.slice(0, MAX_COMPARED);
    expect(MAX_COMPARED).toBe(5);
    expect(toggledSelection({ selected: five, row: rows[5]! })).toBe(five);
  });

  it("adds a row, and takes it off when it is toggled again", () => {
    const one = toggledSelection({ selected: [], row: rows[0]! });
    expect(one.map((row) => row.id)).toEqual(["e0"]);
    expect(toggledSelection({ selected: one, row: rows[0]! })).toEqual([]);
  });

  it("lets a ticked row be unticked while the pick is full", () => {
    const five = rows.slice(0, MAX_COMPARED);
    expect(toggledSelection({ selected: five, row: rows[0]! })).toHaveLength(4);
  });
});

/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import {
  listedPickIds,
  MAX_COMPARED,
  refreshedPicks,
  toggledSelection,
} from "../experiment-compare-selection.ts";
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

  /** @scenario A pick made before the first run shows its run */
  it("takes each pick from the list's fresh row and keeps the ones the list no longer shows", () => {
    const picked = [rows[0]!, rows[1]!];
    const fresh = { ...rows[0]!, name: "Renamed" };
    const refreshed = refreshedPicks({ picks: picked, listed: [fresh, rows[2]!] });
    expect(refreshed.map((row) => row.name)).toEqual(["Renamed", rows[1]!.name]);
  });

  /** @scenario A pick the list no longer shows is still read */
  it("names only the picks the list shows now", () => {
    const ids = listedPickIds({ picks: [rows[0]!, rows[1]!], listed: [rows[1]!, rows[2]!] });
    expect([...ids]).toEqual(["e1"]);
  });

  it("hands back the same picks when nothing changed, so a render does not churn", () => {
    const picked = [rows[0]!];
    expect(refreshedPicks({ picks: picked, listed: [rows[0]!] })).toBe(picked);
  });
});

import { describe, expect, it } from "vitest";

import {
  accumulateSeenValues,
  columnFilterLabel,
  dropFiltersOfMissingColumns,
  offeredValues,
  removeColumnFilter,
  setColumnFilter,
  type ColumnFilter,
} from "../dataset-column-filters.ts";

const contains = (column: string, value: string): ColumnFilter => ({
  column,
  operator: "contains",
  value,
});
const is = (column: string, value: string): ColumnFilter => ({ column, operator: "is", value });

describe("setColumnFilter()", () => {
  it("keeps one filter per column, replacing in place", () => {
    const filters = [contains("a", "x"), is("b", "y")];

    expect(setColumnFilter({ filters, filter: is("a", "z") })).toEqual([
      is("a", "z"),
      is("b", "y"),
    ]);
  });

  it("removes a column's filter when its contains text is blank, but keeps an empty is", () => {
    expect(setColumnFilter({ filters: [contains("a", "x")], filter: contains("a", "  ") })).toEqual(
      [],
    );
    expect(setColumnFilter({ filters: [], filter: is("a", "") })).toEqual([is("a", "")]);
  });

  it("trims contains text", () => {
    expect(setColumnFilter({ filters: [], filter: contains("a", " x ") })).toEqual([
      contains("a", "x"),
    ]);
  });
});

describe("removing and dropping filters", () => {
  it("removes by column", () => {
    expect(
      removeColumnFilter({ filters: [contains("a", "x"), is("b", "y")], column: "a" }),
    ).toEqual([is("b", "y")]);
  });

  it("drops filters whose column is gone", () => {
    expect(
      dropFiltersOfMissingColumns({
        filters: [contains("a", "x"), is("b", "y")],
        columnNames: ["b"],
      }),
    ).toEqual([is("b", "y")]);
  });
});

describe("columnFilterLabel()", () => {
  it("reads like a sentence and flags a hidden column", () => {
    expect(columnFilterLabel({ filter: is("label", "spam") })).toBe("label is spam");
    expect(columnFilterLabel({ filter: contains("text", "refund") })).toBe("text contains refund");
    expect(columnFilterLabel({ filter: is("label", "") })).toBe("label is empty");
    expect(columnFilterLabel({ filter: is("label", "spam"), isHidden: true })).toBe(
      "label is spam (hidden column)",
    );
  });
});

describe("seen values", () => {
  const rows = (values: string[]) => values.map((label) => ({ label }));

  it("accumulates across reads", () => {
    const first = accumulateSeenValues({
      seen: {},
      columnNames: ["label"],
      records: rows(["ham"]),
    });
    const second = accumulateSeenValues({
      seen: first,
      columnNames: ["label"],
      records: rows(["spam", ""]),
    });

    expect([...second.label!].toSorted()).toEqual(["", "ham", "spam"]);
  });

  it("offers a few short labels, sorted", () => {
    const seen = accumulateSeenValues({
      seen: {},
      columnNames: ["label"],
      records: rows(["spam", "ham"]),
    });

    expect(offeredValues({ seen, column: "label", type: "string" })).toEqual(["ham", "spam"]);
  });

  it("offers nothing for free text, long values, json, image or file columns", () => {
    const many = accumulateSeenValues({
      seen: {},
      columnNames: ["label"],
      records: rows(Array.from({ length: 13 }, (_, i) => `v${i}`)),
    });
    const long = accumulateSeenValues({
      seen: {},
      columnNames: ["label"],
      records: rows(["x".repeat(61)]),
    });
    const few = accumulateSeenValues({ seen: {}, columnNames: ["label"], records: rows(["a"]) });

    expect(offeredValues({ seen: many, column: "label", type: "string" })).toEqual([]);
    expect(offeredValues({ seen: long, column: "label", type: "string" })).toEqual([]);
    for (const type of ["json", "image", "file", "list"] as const) {
      expect(offeredValues({ seen: few, column: "label", type })).toEqual([]);
    }
  });
});

import { describe, expect, it } from "vitest";

import {
  hiddenColumnsStorageKey,
  parseHiddenColumns,
  pruneHiddenColumns,
  setColumnHidden,
  visibleColumnsOf,
} from "../dataset-hidden-columns.ts";

const columns = [{ name: "a" }, { name: "b" }, { name: "c" }];

describe("hidden dataset columns", () => {
  it("keys the choice by project and dataset", () => {
    expect(hiddenColumnsStorageKey({ projectId: "p", datasetId: "d" })).toBe(
      "datasets:hidden-columns:p:d",
    );
  });

  /** @scenario Hidden columns read back safely */
  it("reads corrupt storage as nothing hidden", () => {
    expect(parseHiddenColumns(null)).toEqual([]);
    expect(parseHiddenColumns("not json")).toEqual([]);
    expect(parseHiddenColumns('{"a":1}')).toEqual([]);
    expect(parseHiddenColumns("[1,2]")).toEqual([]);
    expect(parseHiddenColumns('["a","a","b"]')).toEqual(["a", "b"]);
  });

  /** @scenario Hidden columns read back safely */
  it("drops names the dataset no longer has, so a re-added name starts visible", () => {
    expect(pruneHiddenColumns({ hidden: ["a", "gone"], columnNames: ["a", "b"] })).toEqual(["a"]);
  });

  /** @scenario Hidden columns read back safely */
  it("shows every column when all would be hidden", () => {
    expect(visibleColumnsOf({ columns, hidden: ["a", "b", "c"] })).toEqual(columns);
    expect(visibleColumnsOf({ columns, hidden: ["a"] })).toEqual([{ name: "b" }, { name: "c" }]);
  });

  /** @scenario Hidden columns read back safely */
  it("forgets a hidden list that covers every column left, so Show all is not stranded", () => {
    expect(pruneHiddenColumns({ hidden: ["b", "c"], columnNames: ["b", "c"] })).toEqual([]);
  });

  it("sets and clears one column", () => {
    expect(setColumnHidden({ hidden: ["a"], name: "b", isHidden: true })).toEqual(["a", "b"]);
    expect(setColumnHidden({ hidden: ["a", "b"], name: "a", isHidden: false })).toEqual(["b"]);
  });
});

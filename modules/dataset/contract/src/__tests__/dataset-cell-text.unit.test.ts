import { describe, expect, it } from "vitest";

import { datasetCellText, stripJsonWhitespace } from "../dataset-cell-text.ts";

describe("datasetCellText()", () => {
  it.each([
    [null, ""],
    [undefined, ""],
    ["", ""],
    ["plain", "plain"],
    [3, "3"],
    [0, "0"],
    [true, "true"],
    [false, "false"],
    [10n, "10"],
    [{ a: [1] }, '{"a":[1]}'],
    [[1, "b", null], '[1,"b",null]'],
  ] as [unknown, string][])("shows case %# as its text", (value, text) => {
    expect(datasetCellText(value)).toBe(text);
  });

  /** @scenario The browser and the server show a cell as the same text */
  it("does not fail on a value that cannot be serialised", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;

    expect(datasetCellText(cycle)).toBe("[unserializable value]");
  });
});

describe("stripJsonWhitespace()", () => {
  it("removes whitespace outside strings and keeps it inside", () => {
    expect(stripJsonWhitespace('{ "a": "x  y",\n "b": [1, 2] }')).toBe('{"a":"x  y","b":[1,2]}');
  });
});

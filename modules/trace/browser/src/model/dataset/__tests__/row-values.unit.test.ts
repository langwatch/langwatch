/** @see modules/trace/specs/add-rows-to-dataset.feature */
import type { DatasetColumns } from "@langwatch/dataset-contract";
import { describe, expect, it } from "vitest";

import { columnsForRows, columnValuesOf, entriesOfRows } from "../row-values.ts";

const ROWS = [
  { input: "Where is my order?", output: "It ships today." },
  { input: "Refund me", output: "No.", expected_output: "fail" },
];
const columnsNamed = (...names: string[]): DatasetColumns =>
  names.map((name) => ({ name, type: "string" }));

describe("filling a dataset's columns from rows of values", () => {
  /** @scenario "A value fills the column named like it" */
  it("matches by name, reads the expected answer as expected or label, and leaves the rest empty", () => {
    const columns = columnsNamed("input", "Output", "expected_answer", "label", "score");
    const names = columnsForRows(ROWS).map(({ name }) => name);
    const columnValues = columnValuesOf({ columns, names, picks: {} });
    expect(columnValues).toEqual({
      input: "input",
      Output: "output",
      expected_answer: "expected_output",
      label: "expected_output",
      score: "",
    });
    expect(entriesOfRows({ rows: ROWS, columnValues, now: 7 })).toEqual([
      {
        id: "7-0",
        selected: true,
        input: "Where is my order?",
        Output: "It ships today.",
        expected_answer: "",
        label: "",
        score: "",
      },
      {
        id: "7-1",
        selected: true,
        input: "Refund me",
        Output: "No.",
        expected_answer: "fail",
        label: "fail",
        score: "",
      },
    ]);
  });

  /** @scenario "A value fills the column named like it" */
  it("reads the expected answer under expected_answer when a variable has the other name", () => {
    const columns = columnsNamed("expected_output", "expected", "label");
    const names = ["output", "expected_output", "expected_answer"];
    expect(columnValuesOf({ columns, names, picks: {} })).toEqual({
      expected_output: "expected_output",
      expected: "expected_answer",
      label: "expected_answer",
    });
  });

  it("keeps a pick over the name, an emptied column included", () => {
    const columns = columnsNamed("input", "output");
    const picks = { input: "output", output: "" };
    expect(columnValuesOf({ columns, names: ["input", "output"], picks })).toEqual(picks);
  });
});

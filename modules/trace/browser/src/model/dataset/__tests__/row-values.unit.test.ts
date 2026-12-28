/** @see modules/trace/specs/add-rows-to-dataset.feature */
import type { DatasetColumns } from "@langwatch/dataset-contract";
import { describe, expect, it } from "vitest";

import { columnsForRows, columnValuesOf, entriesOfRows } from "../row-values.ts";

const ROWS: Readonly<Record<string, string>>[] = [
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

  /** @scenario "A value fills the column named like it" */
  it("prefers the value with the column's exact name", () => {
    const names = ["Input", "input"];
    expect(columnValuesOf({ columns: columnsNamed("input", "Input"), names, picks: {} })).toEqual({
      input: "input",
      Input: "Input",
    });
  });

  /** @scenario "A value named like a field every row has gets a column of its own" */
  it("stores a value named id or selected in a column of another name", () => {
    const rows = [{ id: "order-7", selected: "yes", output: "Done." }];
    const columns = columnsForRows(rows);
    expect(columns.map(({ name }) => name)).toEqual(["id_", "selected_", "output"]);
    const columnValues = columnValuesOf({
      columns,
      names: ["id", "selected", "output"],
      picks: {},
    });
    expect(entriesOfRows({ rows, columnValues, now: 7 })).toEqual([
      { id: "7-0", selected: true, id_: "order-7", selected_: "yes", output: "Done." },
    ]);
  });

  /** @scenario "Picking a value keeps the other cells and the deselected rows" */
  it("refills only the columns whose value changed", () => {
    const filled = { question: "", output: "output" };
    const entries = entriesOfRows({ rows: ROWS, columnValues: filled, now: 7 }).map((entry) => ({
      ...entry,
      output: "Edited",
      selected: false,
    }));
    const columnValues = { question: "input", output: "output", score: "constructor" };
    const held = { picks: {}, filled, entries };
    expect(entriesOfRows({ rows: ROWS, columnValues, held, now: 9 })[1]).toEqual({
      id: "7-1",
      selected: false,
      question: "Refund me",
      output: "Edited",
      score: "",
    });
  });

  it("keeps a pick over the name, an emptied column included", () => {
    const columns = columnsNamed("input", "output");
    const picks = { input: "output", output: "" };
    expect(columnValuesOf({ columns, names: ["input", "output"], picks })).toEqual(picks);
  });
});

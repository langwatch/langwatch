/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import { compareDatasetOf } from "../experiment-compare-dataset.ts";
import { rowOf, runOf } from "./compare-fixtures.ts";

const plain = rowOf({ id: "a", runs: [runOf()] });

describe("compareDatasetOf", () => {
  it("takes the dataset the list names", () => {
    const row = rowOf({ id: "a", runs: [runOf()], dataset: { id: "d1", name: "Tickets" } });
    expect(compareDatasetOf({ row, setup: null })).toEqual({ key: "dataset:d1", name: "Tickets" });
  });

  it("matches a saved dataset by its own id, whichever experiment holds it", () => {
    const setup = {
      activeDatasetId: "local",
      datasets: [{ id: "local", name: "Tickets", type: "saved" as const, datasetId: "d1" }],
    };
    const listed = rowOf({ id: "b", runs: [runOf()], dataset: { id: "d1", name: "Tickets" } });
    expect(compareDatasetOf({ row: plain, setup }).key).toBe(
      compareDatasetOf({ row: listed, setup: null }).key,
    );
  });

  it("never matches an inline dataset of another experiment", () => {
    const setup = {
      activeDatasetId: "local",
      datasets: [{ id: "local", name: "Inline", type: "inline" as const }],
    };
    const other = rowOf({ id: "b", runs: [runOf()] });
    expect(compareDatasetOf({ row: plain, setup }).key).not.toBe(
      compareDatasetOf({ row: other, setup }).key,
    );
  });

  it("records nothing for an SDK experiment", () => {
    expect(compareDatasetOf({ row: plain, setup: undefined })).toEqual({});
  });
});

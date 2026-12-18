import { describe, expect, it } from "vitest";

import { completeDatasetsOf, DATASET_LIST_LIMIT } from "../dataset-list.ts";

const datasets = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `dataset_${index}`, name: `D${index}` }));

describe("completeDatasetsOf", () => {
  /** @scenario "A project at the dataset list limit never reads an older dataset as deleted" */
  it("answers the list when it holds fewer datasets than the limit", () => {
    const list = datasets(3);
    expect(completeDatasetsOf(list)).toBe(list);
  });

  /** @scenario "A project at the dataset list limit never reads an older dataset as deleted" */
  it("answers nothing for a list at the limit, which may leave older datasets out", () => {
    expect(completeDatasetsOf(datasets(DATASET_LIST_LIMIT))).toBeUndefined();
  });

  it("answers nothing before the list loads", () => {
    expect(completeDatasetsOf(undefined)).toBeUndefined();
  });
});

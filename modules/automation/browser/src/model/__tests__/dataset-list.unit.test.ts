import { describe, expect, it } from "vitest";

import { completeDatasetsOf, DATASET_LIST_LIMIT, provesDatasetDeletion } from "../dataset-list.ts";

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

describe("provesDatasetDeletion", () => {
  const fresh = { data: datasets(3), isFetchedAfterMount: true, isFetching: false, isError: false };

  /** @scenario "A project at the dataset list limit never reads an older dataset as deleted" */
  it("proves a deletion only from a complete list the server answered this visit", () => {
    expect(provesDatasetDeletion(fresh)).toBe(true);
    expect(provesDatasetDeletion({ ...fresh, data: datasets(DATASET_LIST_LIMIT) })).toBe(false);
  });

  /** @scenario "A project at the dataset list limit never reads an older dataset as deleted" */
  it("never proves it from a cached list, one refreshing, or one whose refresh failed", () => {
    expect(provesDatasetDeletion({ ...fresh, isFetchedAfterMount: false })).toBe(false);
    expect(provesDatasetDeletion({ ...fresh, isFetching: true })).toBe(false);
    expect(provesDatasetDeletion({ ...fresh, isError: true })).toBe(false);
  });
});

/** The most datasets the project's dataset list returns, newest first. */
export const DATASET_LIST_LIMIT = 200;

/**
 * The project's datasets when the list holds all of them, so a dataset missing from it was
 * deleted. A list at its limit may leave older datasets out, so it proves nothing.
 */
export function completeDatasetsOf<T>(
  datasets: readonly T[] | undefined,
): readonly T[] | undefined {
  if (!datasets || datasets.length >= DATASET_LIST_LIMIT) return undefined;
  return datasets;
}

/** The dataset list read as its query reports it. */
export interface DatasetListRead<T> {
  data: readonly T[] | undefined;
  isFetchedAfterMount: boolean;
  isFetching: boolean;
  isError: boolean;
}

/**
 * Whether a dataset missing from the list was deleted: only a complete list the server answered
 * this visit proves it. A cached list, one still refreshing, or one whose refresh failed does not.
 */
export function provesDatasetDeletion<T>(read: DatasetListRead<T>): boolean {
  if (!read.isFetchedAfterMount || read.isFetching || read.isError) return false;
  return completeDatasetsOf(read.data) !== undefined;
}

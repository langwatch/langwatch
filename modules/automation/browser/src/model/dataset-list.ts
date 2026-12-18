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

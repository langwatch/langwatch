import type { CompareDataset } from "./experiment-compare-column.ts";
import type { ExperimentListRow } from "./experiment-list-row.ts";

/** The slice of a workbench setup that names its datasets. */
export type SetupDatasets = {
  activeDatasetId?: string;
  datasets: { id: string; name: string; type?: "inline" | "saved"; datasetId?: string }[];
};

/**
 * The dataset an experiment is set up with. A saved dataset is told apart by its own id, so two
 * experiments on it match. An inline one belongs to its experiment, so it never matches another.
 * Nothing is guessed for an SDK experiment, which records none.
 */
export function compareDatasetOf({
  row,
  setup,
}: {
  row: ExperimentListRow;
  setup: SetupDatasets | null | undefined;
}): CompareDataset {
  if (row.dataset) return { key: `dataset:${row.dataset.id}`, name: row.dataset.name };
  const active = setup?.datasets.find((dataset) => dataset.id === setup.activeDatasetId);
  if (!active) return {};
  const key =
    active.type === "saved" && active.datasetId
      ? `dataset:${active.datasetId}`
      : `inline:${row.id}:${active.id}`;
  return { key, name: active.name };
}

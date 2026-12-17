import type { LangyAskRequest } from "@langwatch/langy-contract";

/** What Langy is asked when the reader turns a dataset into agent tests. */
export const SCENARIOS_FROM_DATASET_QUESTION =
  "Create scenarios from this dataset: look at its rows and turn them into agent tests (scenarios), filed in a fitting test suite.";

/**
 * The ask "Create scenarios" hands Langy: the question, with the dataset attached under the
 * same key as the page's own dataset chip, so the two are one chip.
 * Spec: modules/dataset/specs/dataset-create-scenarios.feature
 */
export function scenariosFromDatasetRequest({
  datasetId,
  name,
}: {
  datasetId: string;
  name: string | undefined;
}): LangyAskRequest {
  return {
    question: SCENARIOS_FROM_DATASET_QUESTION,
    context: [
      {
        kind: "dataset",
        ref: datasetId,
        label: name ? `dataset: ${name}` : `dataset ${datasetId}`,
        key: `dataset:${datasetId}`,
      },
    ],
  };
}

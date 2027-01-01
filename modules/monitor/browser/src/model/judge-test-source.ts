/** Where Test it's rows come from on an evaluator's page, named by one key each. Pure. */

/** The member's own query over their traces. */
export const TRACES_SOURCE = "traces";
/** Rows typed by hand. */
export const TYPED_SOURCE = "typed";

const MONITOR = "monitor:";
const DATASET = "dataset:";

export const monitorSourceOf = (monitorId: string) => `${MONITOR}${monitorId}`;
export const datasetSourceOf = (datasetId: string) => `${DATASET}${datasetId}`;

export function datasetIdOf(source: string): string | undefined {
  return source.startsWith(DATASET) ? source.slice(DATASET.length) : undefined;
}

/** How many blank rows Typed rows opens with. */
export const TYPED_ROWS = 3;

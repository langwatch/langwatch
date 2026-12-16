import { describe, expect, it } from "vitest";

import { DATASET_HANDOFF_MAX_TRACES, datasetHandoff } from "../annotation-dataset-handoff.ts";

const ids = (count: number) => Array.from({ length: count }, (_, i) => `trace_${i}`);

describe("datasetHandoff()", () => {
  describe("given a list within what one hand-off takes", () => {
    /** @scenario The dataset hand-off takes a bounded number of traces and says what it left out */
    it("takes every trace and says nothing", () => {
      const handoff = datasetHandoff({ traceIds: ids(3) });

      expect(handoff.traceIds).toEqual(ids(3));
      expect(handoff.leftOut).toBeUndefined();
    });
  });

  describe("given a list longer than one hand-off takes", () => {
    /** @scenario The dataset hand-off takes a bounded number of traces and says what it left out */
    it("takes the first traces and names how many were left out", () => {
      const handoff = datasetHandoff({ traceIds: ids(DATASET_HANDOFF_MAX_TRACES + 50) });

      expect(handoff.traceIds).toEqual(ids(DATASET_HANDOFF_MAX_TRACES));
      expect(handoff.leftOut?.title).toBe(
        `Adding the first ${DATASET_HANDOFF_MAX_TRACES} of ${DATASET_HANDOFF_MAX_TRACES + 50} traces`,
      );
    });
  });
});

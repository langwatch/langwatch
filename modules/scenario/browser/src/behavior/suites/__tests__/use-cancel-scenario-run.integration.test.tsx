/**
 * Stopping a whole batch: a suite run is stopped through the suite run itself, so the runs a
 * capped suite run still holds back are never queued.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCancelScenarioRun } from "../use-cancel-scenario-run.ts";

const suiteCancel = vi.hoisted(() => vi.fn());
const scenarioCancel = vi.hoisted(() => vi.fn());

vi.mock("../../scenario-api.ts", () => ({
  api: {
    suites: { cancelRun: { useMutation: () => ({ mutate: suiteCancel, isPending: false }) } },
  },
}));

vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    useUtils: () => ({ scenarios: {} }),
    scenarios: {
      cancelJob: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      cancelBatchRun: { useMutation: () => ({ mutate: scenarioCancel, isPending: false }) },
    },
  },
}));

describe("useCancelScenarioRun", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("when every run of a suite run is cancelled", () => {
    it("stops the suite run itself rather than only the runs the scenario store holds", () => {
      const { result } = renderHook(() => useCancelScenarioRun());
      const params = {
        projectId: "project_1",
        scenarioSetId: "__internal__suite_1__suite",
        batchRunId: "batch_1",
      };

      result.current.cancelBatchRun(params);

      expect(suiteCancel).toHaveBeenCalledWith(params);
      expect(scenarioCancel).not.toHaveBeenCalled();
    });
  });

  describe("when every run of a batch outside a suite is cancelled", () => {
    it("cancels the batch's runs through the scenario owner", () => {
      const { result } = renderHook(() => useCancelScenarioRun());
      const params = { projectId: "project_1", scenarioSetId: "my-set", batchRunId: "batch_1" };

      result.current.cancelBatchRun(params);

      expect(scenarioCancel).toHaveBeenCalledWith(params);
      expect(suiteCancel).not.toHaveBeenCalled();
    });
  });
});

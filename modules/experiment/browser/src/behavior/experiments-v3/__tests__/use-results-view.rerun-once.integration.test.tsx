/**
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  DatasetReference,
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../../model/experiments-v3/types.ts";
import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useResultsView } from "../use-results-view.ts";

const targets: TargetConfig[] = [
  { id: "a", type: "prompt", inputs: [], outputs: [], mappings: {} },
];
const evaluators: EvaluatorConfig[] = [
  { id: "e1", evaluatorType: "langevals/exact_match", inputs: [], mappings: {} },
];

const seed = (rows: number) => {
  const columns = [{ id: "q", name: "q", type: "string" as const }];
  const dataset: DatasetReference = {
    id: "d",
    name: "d",
    type: "inline",
    columns,
    inline: { columns, records: { q: Array.from({ length: rows }, (_, i) => `q${i}`) } },
  };
  const results: EvaluationResults = {
    status: "idle",
    targetOutputs: { a: Array.from({ length: rows }, () => "out") },
    targetMetadata: {},
    errors: {},
    evaluatorResults: {
      a: { e1: Array.from({ length: rows }, () => ({ status: "processed", passed: false })) },
    },
  };
  useEvaluationsV3Store.setState({
    targets,
    evaluators,
    datasets: [dataset],
    activeDatasetId: "d",
    results,
  });
  return results;
};

describe("rerunning failed rows from the results view", () => {
  const execute = vi.fn(async () => ({ completed: true, rowIndices: [] as number[] }));

  beforeEach(() => {
    execute.mockClear();
    useEvaluationsV3Store.getState().reset();
  });
  afterEach(cleanup);

  const mount = (rows: number) => {
    const results = seed(rows);
    return renderHook(useResultsView, {
      initialProps: {
        targets,
        evaluators,
        results,
        rowCount: rows,
        displayRowCount: rows + 1,
        activeDatasetId: "d",
        execute,
        isExecutionRunning: false,
      },
    });
  };

  /** @scenario "Confirming twice starts one rerun" */
  it("starts one run when a rerun of 25 cells or fewer is asked for twice in one task", () => {
    const { result } = mount(10);

    act(() => {
      result.current.rerunFailed({});
      result.current.rerunFailed({});
    });

    expect(execute).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Confirming twice starts one rerun" */
  it("starts one run when a large rerun is confirmed twice in one task", () => {
    const { result } = mount(26);
    act(() => result.current.rerunFailed({}));
    expect(execute).not.toHaveBeenCalled();
    const { confirmRerun } = result.current;

    act(() => {
      confirmRerun();
      confirmRerun();
    });

    expect(execute).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Confirming twice starts one rerun" */
  it("leaves no question open when the started run has already cleared the results", () => {
    const { result } = mount(40);
    act(() => result.current.rerunFailed({}));
    const { confirmRerun } = result.current;
    // A started run clears the cells it reruns, so the failures read differently right away.
    execute.mockImplementationOnce(async () => {
      seed(30);
      return { completed: true, rowIndices: [] };
    });

    act(() => {
      confirmRerun();
      confirmRerun();
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.current.pendingRerun).toBeUndefined();
  });
});

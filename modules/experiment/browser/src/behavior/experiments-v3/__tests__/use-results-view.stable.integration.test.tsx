/**
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type {
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../../model/experiments-v3/types.ts";
import { useResultsView } from "../use-results-view.ts";

const targets: TargetConfig[] = [
  { id: "a", type: "prompt", inputs: [], outputs: [], mappings: {} },
];
const evaluators: EvaluatorConfig[] = [
  { id: "e1", evaluatorType: "langevals/exact_match", inputs: [], mappings: {} },
];
const execute = async () => undefined;

const resultsWith = (passed: boolean[], executing?: Set<string>): EvaluationResults => ({
  status: "running",
  targetOutputs: { a: passed.map(() => "out") },
  targetMetadata: {},
  errors: {},
  evaluatorResults: { a: { e1: passed.map((ok) => ({ status: "processed", passed: ok })) } },
  executingCells: executing,
});

const propsFor = (results: EvaluationResults) => ({
  targets,
  evaluators,
  results,
  rowCount: 4,
  displayRowCount: 5,
  activeDatasetId: "d",
  execute,
  isExecutionRunning: true,
});

describe("useResultsView while results stream", () => {
  afterEach(cleanup);

  /** @scenario "The context value stays the same while results stream during a run" */
  it("keeps the same value for a streamed result while a view holds the rows", () => {
    const executing = new Set(["1:a"]);
    const { result, rerender } = renderHook(useResultsView, {
      initialProps: propsFor(resultsWith([true, false, false, true], executing)),
    });
    act(() =>
      result.current.setView({
        status: "failed",
        review: "any",
        categories: [],
        noCategory: false,
        sort: { type: "dataset" },
      }),
    );
    rerender(propsFor(resultsWith([true, false, false, true], executing)));
    const before = result.current;

    rerender(propsFor(resultsWith([true, true, false, true], executing)));

    expect(result.current).toBe(before);
  });

  /** @scenario "The context value stays the same while results stream during a run" */
  it("keeps the same value for a streamed result while no view is on", () => {
    const executing = new Set(["1:a"]);
    const { result, rerender } = renderHook(useResultsView, {
      initialProps: propsFor(resultsWith([true, false, false, true], executing)),
    });
    const before = result.current;

    rerender(propsFor(resultsWith([true, true, false, true], executing)));

    expect(result.current).toBe(before);
  });
});

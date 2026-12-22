/**
 * @vitest-environment jsdom
 *
 * A run that skipped every row judged nothing, so the empty table says so, links to Model
 * Providers and offers Retry, instead of claiming nothing matches the filters.
 * @see specs/traces-v2/instant-eval-search.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ExplorerInstantEvalProgress } from "@langwatch/instant-eval-contract";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import {
  emptyContent,
  emptyStateActions,
  EmptyFilterStateView,
  finishedEmptyRunOf,
  skippedEmptyRunOf,
} from "../empty-filter-state.tsx";

const QUERY = 'eval:"is the user annoyed"';
const CHIP = { key: "chip-1", runId: "run_1", field: "eval", question: "is the user annoyed" };

function finishedRun(over: Partial<ExplorerInstantEvalProgress>): ExplorerInstantEvalProgress {
  return {
    id: "run_1",
    status: "finished",
    total: 12,
    progress: 12,
    matched: 0,
    failed: 0,
    skipped: 12,
    error: null,
    priceUsd: 0,
    finishedAtMs: 1,
    ...over,
  };
}

/** The empty table for one finished run behind the query, as the trace table composes it. */
function renderEmpty({
  run,
  queryText = QUERY,
}: {
  run: ExplorerInstantEvalProgress;
  queryText?: string;
}) {
  const retried: string[] = [];
  const runs = { run_1: run };
  const skipped = skippedEmptyRunOf({ chips: [CHIP], runs });
  const content = emptyContent({
    activeLensId: "all-traces",
    hasFilters: true,
    rangeHours: 24,
    isJudging: false,
    finishedEmptyRun: finishedEmptyRunOf({ chips: [CHIP], runs, queryText }),
    skippedEmptyRun: skipped,
  });
  const actions = emptyStateActions({
    activeLensId: "all-traces",
    hasFilters: true,
    isJudging: false,
    rangeHours: 24,
    unjudgedChip: null,
    clearAll: () => undefined,
    selectLens: () => undefined,
    setTimeRange: () => undefined,
    judgeTheseResults: () => undefined,
    retryFailedEval: skipped ? () => retried.push(skipped.chip.key) : null,
  });
  renderWithDesignSystem(<EmptyFilterStateView content={content} actions={actions} />);
  return { retried };
}

describe("<EmptyFilterStateView /> after a run that skipped every row", () => {
  afterEach(() => {
    cleanup();
  });

  describe("when the table has no rows", () => {
    /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
    it("says the eval judged nothing, links to Model Providers and retries on click", () => {
      const { retried } = renderEmpty({ run: finishedRun({}) });

      expect(screen.getByText("The Instant Eval judged nothing")).toBeInTheDocument();
      expect(screen.queryByText("Nothing matches these filters")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open Model Providers" })).toHaveAttribute(
        "href",
        "/settings/model-providers",
      );

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(retried).toEqual(["chip-1"]);
    });
  });

  describe("when the chip is under NOT", () => {
    /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
    it("still says the eval judged nothing, since NOT keeps judged no verdicts only", () => {
      renderEmpty({ run: finishedRun({}), queryText: `NOT ${QUERY}` });

      expect(screen.getByText("The Instant Eval judged nothing")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });
  });

  describe("when the run judged some rows and matched none", () => {
    it("keeps the found-no-matches state and offers no Retry", () => {
      renderEmpty({ run: finishedRun({ skipped: 4 }) });

      expect(screen.getByText("The Instant Eval found no matches")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    });
  });
});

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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useExplorerStore } from "../../../../../behavior/explorer.store.ts";
import "@testing-library/jest-dom/vitest";

import { useSearchSubmitRequestStore } from "../../../../../features/explorer/behavior/search-submit-request.store.ts";
import { useInstantEvalRunStore } from "../../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import { EmptyFilterState } from "../empty-filter-state.tsx";

const QUERY = 'eval:"is the user annoyed"';

vi.mock("../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1", kind: "application" } }),
}));

vi.mock("../../../../../features/explorer/behavior/use-explorer-counts.ts", () => ({
  useExplorerCounts: () => ({ instantEval: null }),
}));

vi.mock("../../../../../features/instant-eval/behavior/use-instant-eval-runs.ts", () => ({
  useInstantEvalRuns: () => ({
    chips: [{ key: "chip-1", runId: "run_1", field: "eval", question: "is the user annoyed" }],
  }),
}));
vi.mock("../../../../../features/instant-eval/behavior/use-has-unjudgeable-eval.ts", () => ({
  useHasUnjudgeableEval: () => false,
}));

vi.mock("../query-breakdown-chips.tsx", () => ({
  QueryBreakdownChips: () => null,
}));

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

describe("<EmptyFilterState /> after a run that skipped every row", () => {
  beforeEach(() => {
    useSearchSubmitRequestStore.getState().clear();
    useExplorerStore.getState().clearAll();
    useExplorerStore.getState().applyQueryText(QUERY);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  describe("when the table has no rows", () => {
    /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
    it("says the eval judged nothing, links to Model Providers and retries on click", () => {
      useInstantEvalRunStore.setState({ runs: { run_1: finishedRun({}) } });
      renderWithDesignSystem(<EmptyFilterState />);

      expect(screen.getByText("The Instant Eval judged nothing")).toBeInTheDocument();
      expect(screen.queryByText("Nothing matches these filters")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open Model Providers" })).toHaveAttribute(
        "href",
        "/settings/model-providers",
      );

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(useSearchSubmitRequestStore.getState().request).toEqual({ text: QUERY, nonce: 1 });
    });
  });

  describe("when the chip is under NOT", () => {
    /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
    it("still says the eval judged nothing, since NOT keeps judged no verdicts only", () => {
      useExplorerStore.getState().applyQueryText(`NOT ${QUERY}`);
      useInstantEvalRunStore.setState({ runs: { run_1: finishedRun({}) } });
      renderWithDesignSystem(<EmptyFilterState />);

      expect(screen.getByText("The Instant Eval judged nothing")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });
  });

  describe("when the run judged some rows and matched none", () => {
    it("keeps the found-no-matches state and offers no Retry", () => {
      useInstantEvalRunStore.setState({ runs: { run_1: finishedRun({ skipped: 4 }) } });
      renderWithDesignSystem(<EmptyFilterState />);

      expect(screen.getByText("The Instant Eval found no matches")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    });
  });
});

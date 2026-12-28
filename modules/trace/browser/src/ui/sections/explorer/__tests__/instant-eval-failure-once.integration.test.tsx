/**
 * @vitest-environment jsdom
 *
 * A failed Instant Eval over an empty table: the bar says why once, with Retry.
 * @see specs/traces-v2/instant-eval-search.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { instantEvalRunKey } from "@langwatch/trace-contract";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));
vi.mock("../../../../behavior/writes/use-trace-writes.ts", () => ({
  useCancelInstantEval: () => ({ mutate: vi.fn() }),
}));
vi.mock("../../../../features/explorer/behavior/use-explorer-counts.ts", () => ({
  useExplorerCounts: () => ({ instantEval: null }),
}));
vi.mock("../trace-table/query-breakdown-chips.tsx", () => ({
  QueryBreakdownChips: () => null,
}));

import { useExplorerStore } from "../../../../behavior/explorer.store.ts";
import { useInstantEvalRunStore } from "../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import { InstantEvalProgressBanner } from "../instant-eval-progress-banner.tsx";
import { EmptyFilterState } from "../trace-table/empty-filter-state.tsx";

const wrapper = ({ children }: { children: ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

const QUERY = 'status:error AND eval:"the user is annoyed"';
const key = instantEvalRunKey({
  question: "the user is annoyed",
  target: "traces",
  otherQuery: "status:error",
  window: { from: 1_000, to: 2_000 },
});
const REASON = "This Instant Eval stopped before it finished.";

beforeEach(() => {
  useExplorerStore.getState().clearAll();
  useExplorerStore.setState({
    queryText: QUERY,
    debouncedQueryText: QUERY,
    debouncedTimeRange: { from: 1_000, to: 2_000 },
    timeRange: { from: 1_000, to: 2_000 },
    evalRuns: { [key]: "run-1" },
    activeLensId: "all-traces",
  });
  useInstantEvalRunStore.setState({ runs: {}, stoppedByUser: {}, quiet: {}, settled: {} });
  useInstantEvalRunStore.getState().setRun({
    id: "run-1",
    status: "failed",
    total: 8,
    progress: 0,
    matched: null,
    failed: 0,
    skipped: 0,
    error: "instant_eval_stalled",
    priceUsd: 0,
    finishedAtMs: Date.now(),
  });
});

afterEach(() => cleanup());

describe("given a stalled Instant Eval and an empty table", () => {
  /** @scenario "A failed run over an empty table says why once" */
  it("says why once, in the bar, with a single Retry", () => {
    render(
      <>
        <InstantEvalProgressBanner />
        <EmptyFilterState />
      </>,
      { wrapper },
    );

    expect(screen.getAllByText(new RegExp(REASON))).toHaveLength(1);
    expect(screen.getByTestId("instant-eval-failure").textContent).toContain(REASON);
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(screen.getByText("No judged results to show")).toBeTruthy();
  });
});

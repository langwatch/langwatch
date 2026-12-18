/**
 * The review filter on the hook, over the real feedback list and writes (a fake fetch answers
 * the tRPC client). Rows are the board's own: traces `a-<row>` on target a.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { httpLink } from "@trpc/client";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_RESULTS_VIEW } from "../../../model/experiments-v3/results-view.ts";
import type {
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../../model/experiments-v3/types.ts";
import type { FeedbackEntry } from "../../../model/result-feedback.ts";
import { experimentApi } from "../../experiment-api.ts";
import { useResultFeedbackHandle } from "../../result-feedback-context.ts";
import { ResultFeedbackScope } from "../../result-feedback-scope.tsx";
import type { ExecuteFailedRows } from "../rerun-failed-rows.ts";
import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useResultsView } from "../use-results-view.ts";
import { ReviewHost } from "./review-host.test-helpers.tsx";

const TRPC_URL = "http://ui.test/api/trpc";
const targets: TargetConfig[] = [
  { id: "a", type: "prompt", inputs: [], outputs: [], mappings: {} },
];
const evaluators: EvaluatorConfig[] = [
  { id: "e1", evaluatorType: "langevals/exact_match", inputs: [], mappings: {} },
];
const rows = [0, 1, 2, 3];

const entry = (row: number, verdict: "up" | "down", by = "sam"): FeedbackEntry => ({
  id: `fb-${row}-${by}`,
  rowIndex: row,
  targetId: "a",
  traceId: `a-${row}`,
  runId: "run-1",
  verdict,
  comment: null,
  category: null,
  author: { id: by, name: by === "me" ? "Me" : by },
  createdAt: 1,
  updatedAt: 1,
  isStoredInRun: true,
  isOwn: by === "me",
});

const resultsOf = (executing?: Set<string>): EvaluationResults => ({
  status: executing ? "running" : "idle",
  runId: "run-1",
  targetOutputs: { a: rows.map(() => "out") },
  targetMetadata: { a: rows.map((row) => ({ traceId: `a-${row}` })) },
  errors: {},
  evaluatorResults: { a: { e1: rows.map((row) => ({ status: "processed", passed: row !== 1 })) } },
  executingCells: executing,
});

const propsOf = ({
  results = resultsOf(),
  rowCount = 4,
  isExecutionRunning = false,
  execute = async () => undefined,
}: {
  results?: EvaluationResults;
  rowCount?: number;
  isExecutionRunning?: boolean;
  execute?: ExecuteFailedRows;
} = {}) => ({
  targets,
  evaluators,
  results,
  rowCount,
  displayRowCount: rowCount + 1,
  activeDatasetId: "d",
  execute,
  isExecutionRunning,
});

function renderReview(initial: FeedbackEntry[]) {
  const saved: FeedbackEntry[] = [];
  const fetch: typeof globalThis.fetch = async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const path = url.pathname.slice(new URL(TRPC_URL).pathname.length + 1);
    if (path === "experiments.listResultFeedback") {
      return Response.json({
        result: { data: { entries: [...initial, ...saved], isTruncated: false } },
      });
    }
    const input = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
      string,
      unknown
    >;
    const rowIndex = input.rowIndex as number;
    const saving = {
      ...entry(rowIndex, input.verdict as "up" | "down", "me"),
      category: (input.category as string | undefined) ?? null,
    };
    saved.push(saving);
    return Response.json({ result: { data: saving } });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = experimentApi.createClient({ links: [httpLink({ url: TRPC_URL, fetch })] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ReviewHost>
      <experimentApi.Provider client={client} queryClient={queryClient}>
        <ResultFeedbackScope projectId="p" experimentId="x" runId="run-1" storedOnly={false}>
          {children}
        </ResultFeedbackScope>
      </experimentApi.Provider>
    </ReviewHost>
  );
  return renderHook(
    (props: ReturnType<typeof propsOf>) => ({
      view: useResultsView(props),
      feedback: useResultFeedbackHandle()!,
    }),
    { wrapper, initialProps: propsOf() },
  );
}

const show = (hook: ReturnType<typeof renderReview>, review: "bad" | "good" | "unreviewed") =>
  act(() => hook.result.current.view.setView({ ...DEFAULT_RESULTS_VIEW, review }));
const shown = (hook: ReturnType<typeof renderReview>) =>
  hook.result.current.view.visibleRows.filter((row) => row < 4);
const rateRow = (hook: ReturnType<typeof renderReview>, row: number, category?: string) =>
  act(async () => {
    hook.result.current.view.pinRow(row);
    await hook.result.current.feedback.rate({
      cell: { rowIndex: row, targetId: "a", traceId: `a-${row}` },
      verdict: "up",
      comment: undefined,
      category,
    });
  });

describe("useResultsView with a review filter", () => {
  beforeEach(() => useEvaluationsV3Store.getState().reset());
  afterEach(cleanup);

  /** @scenario "The review choices appear only once someone left a verdict" */
  it("knows there is no feedback until a verdict is listed, then offers people and counts", async () => {
    const hook = renderReview([entry(1, "down"), entry(2, "up", "me")]);
    expect(hook.result.current.view.hasFeedback).toBe(false);

    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    act(() => hook.result.current.view.setMenuOpen(true));

    expect(hook.result.current.view.reviewers).toEqual([
      { id: "me", label: "You" },
      { id: "sam", label: "sam" },
    ]);
    expect(hook.result.current.view.reviewCounts).toEqual({ bad: 1, good: 1, unreviewed: 2 });
  });

  /** @scenario "Rating a row while not reviewed is on keeps the row until the filter changes" */
  it("keeps a row the person rated until the filter changes", async () => {
    const hook = renderReview([entry(1, "down")]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    show(hook, "unreviewed");
    expect(shown(hook)).toEqual([0, 2, 3]);

    await rateRow(hook, 2);

    expect(shown(hook)).toEqual([0, 2, 3]);
    show(hook, "unreviewed");
    expect(shown(hook)).toEqual([0, 3]);
  });

  /** @scenario "A row the person rated stays while the review is on" */
  it("drops the pinned rows when the number of rows changes", async () => {
    const hook = renderReview([entry(1, "down")]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    show(hook, "unreviewed");
    await rateRow(hook, 2);

    hook.rerender(propsOf({ rowCount: 5 }));
    expect(shown(hook)).toEqual([0, 3]);

    // Neither another rating nor the old number of rows brings the dropped pin back.
    await rateRow(hook, 0);
    expect(shown(hook)).toEqual([0, 3]);
    hook.rerender(propsOf());
    expect(shown(hook)).toEqual([3]);
  });

  /** @scenario "Rows hold still while a run goes with a review on" */
  it("holds the verdicts that decide the rows while a run goes, and follows after", async () => {
    const hook = renderReview([entry(1, "down")]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    show(hook, "unreviewed");
    hook.rerender(propsOf({ results: resultsOf(new Set(["3:a"])), isExecutionRunning: true }));

    await act(() =>
      hook.result.current.feedback.rate({
        cell: { rowIndex: 0, targetId: "a", traceId: "a-0" },
        verdict: "up",
        comment: undefined,
      }),
    );
    expect(shown(hook)).toEqual([0, 2, 3]);

    hook.rerender(propsOf());
    expect(shown(hook)).toEqual([2, 3]);
  });

  /** @scenario "Rows hold still while a run goes with a review on" */
  it("holds the menu counts with the rows while a run goes, and follows after", async () => {
    const hook = renderReview([entry(1, "down")]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    act(() => hook.result.current.view.setMenuOpen(true));
    show(hook, "unreviewed");
    await waitFor(() =>
      expect(hook.result.current.view.reviewCounts).toEqual({ bad: 1, good: 0, unreviewed: 3 }),
    );
    hook.rerender(propsOf({ results: resultsOf(new Set(["3:a"])), isExecutionRunning: true }));

    await act(() =>
      hook.result.current.feedback.rate({
        cell: { rowIndex: 0, targetId: "a", traceId: "a-0" },
        verdict: "up",
        comment: undefined,
      }),
    );
    expect(hook.result.current.view.reviewCounts).toEqual({ bad: 1, good: 0, unreviewed: 3 });

    hook.rerender(propsOf());
    await waitFor(() =>
      expect(hook.result.current.view.reviewCounts).toEqual({ bad: 1, good: 1, unreviewed: 2 }),
    );
  });

  /** @scenario "The review filter resets with the experiment and dataset and is not saved" */
  it("starts clean on another experiment and leaves the saved board alone", async () => {
    const hook = renderReview([entry(1, "down")]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    const saved = JSON.stringify(useEvaluationsV3Store.getState().ui);
    show(hook, "bad");
    expect(shown(hook)).toEqual([1]);
    expect(JSON.stringify(useEvaluationsV3Store.getState().ui)).toBe(saved);

    act(() => useEvaluationsV3Store.setState({ experimentId: "another" }));

    expect(hook.result.current.view.view.review).toBe("any");
    expect(shown(hook)).toEqual([0, 1, 2, 3]);
  });

  /** @scenario "The category filter resets with the experiment and dataset and is not saved" */
  it("starts a category filter clean on another experiment and leaves the saved board alone", async () => {
    const hook = renderReview([{ ...entry(1, "down"), category: "Wrong tone" }]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    const saved = JSON.stringify(useEvaluationsV3Store.getState().ui);
    act(() =>
      hook.result.current.view.setView({ ...DEFAULT_RESULTS_VIEW, categories: ["Wrong tone"] }),
    );
    expect(shown(hook)).toEqual([1]);
    expect(JSON.stringify(useEvaluationsV3Store.getState().ui)).toBe(saved);

    act(() => useEvaluationsV3Store.setState({ experimentId: "another" }));

    expect(hook.result.current.view.view.categories).toEqual([]);
    expect(shown(hook)).toEqual([0, 1, 2, 3]);
  });

  /** @scenario "A row the person rated stays while a category is on" */
  it("keeps a row rated out of a category-only view until the filter changes", async () => {
    const hook = renderReview([{ ...entry(1, "down"), category: "Wrong tone" }]);
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    act(() => hook.result.current.view.setView({ ...DEFAULT_RESULTS_VIEW, noCategory: true }));
    expect(shown(hook)).toEqual([0, 2, 3]);

    await rateRow(hook, 2, "Wrong tone");

    expect(shown(hook)).toEqual([0, 2, 3]);
    act(() => hook.result.current.view.setView({ ...DEFAULT_RESULTS_VIEW, noCategory: true }));
    expect(shown(hook)).toEqual([0, 3]);
  });

  /** @scenario "A review narrows the other counts but never the rerun" */
  it("reruns every failed row of the dataset while a review shows only some", async () => {
    const columns = [{ id: "q", name: "q", type: "string" as const }];
    const failing: EvaluationResults = {
      ...resultsOf(),
      evaluatorResults: {
        a: { e1: rows.map((row) => ({ status: "processed", passed: row === 0 || row === 3 })) },
      },
    };
    useEvaluationsV3Store.setState({
      targets,
      evaluators,
      results: failing,
      activeDatasetId: "d",
      datasets: [
        {
          id: "d",
          name: "d",
          type: "inline",
          columns,
          inline: { columns, records: { q: ["a", "b", "c", "d"] } },
        },
      ],
    });
    const scopes: unknown[] = [];
    const hook = renderReview([entry(1, "down")]);
    hook.rerender(
      propsOf({
        results: failing,
        execute: async (scope) => {
          scopes.push(scope);
          return undefined;
        },
      }),
    );
    await waitFor(() => expect(hook.result.current.view.hasFeedback).toBe(true));
    show(hook, "bad");
    expect(shown(hook)).toEqual([1]);

    act(() => hook.result.current.view.rerunFailed({}));

    await waitFor(() =>
      expect(scopes).toEqual([{ type: "target-rows", targetIds: ["a"], rowIndices: [1, 2] }]),
    );
  });
});

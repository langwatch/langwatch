/**
 * The review choices of the results filter menu, on the real hook and feedback list.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { httpLink } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { experimentApi } from "../../../../behavior/experiment-api.ts";
import { ReviewHost } from "../../../../behavior/experiments-v3/__tests__/review-host.test-helpers.tsx";
import { useEvaluationsV3Store } from "../../../../behavior/experiments-v3/use-evaluations-v3-store.ts";
import {
  ResultsViewContext,
  useResultsView,
} from "../../../../behavior/experiments-v3/use-results-view.ts";
import { ResultFeedbackScope } from "../../../../behavior/result-feedback-scope.tsx";
import type { EvaluationResults, EvaluatorConfig } from "../../../../model/experiments-v3/types.ts";
import type { FeedbackEntry } from "../../../../model/result-feedback.ts";
import { ResultsViewControl, ResultsViewEmpty } from "../results-view-control.tsx";

const TRPC_URL = "http://ui.test/api/trpc";
const rows = [0, 1, 2, 3];
const targets = [{ id: "a", type: "prompt" as const, inputs: [], outputs: [], mappings: {} }];
const evaluators: EvaluatorConfig[] = [
  { id: "e1", evaluatorType: "langevals/exact_match", inputs: [], mappings: {} },
];
const results: EvaluationResults = {
  status: "idle",
  runId: "run-1",
  targetOutputs: { a: rows.map(() => "out") },
  targetMetadata: { a: rows.map((row) => ({ traceId: `a-${row}` })) },
  errors: {},
  evaluatorResults: { a: { e1: rows.map(() => ({ status: "processed", passed: true })) } },
};

const verdict = (row: number, verdict: "up" | "down", by: string): FeedbackEntry => ({
  id: `fb-${row}-${by}`,
  rowIndex: row,
  targetId: "a",
  traceId: `a-${row}`,
  runId: "run-1",
  verdict,
  comment: null,
  category: null,
  author: { id: by, name: by },
  createdAt: 1,
  updatedAt: 1,
  isStoredInRun: true,
  isOwn: by === "me",
});

function Board({ board = results }: { board?: EvaluationResults }) {
  const api = useResultsView({
    targets,
    evaluators,
    results: board,
    rowCount: 4,
    displayRowCount: 5,
    activeDatasetId: "d",
    execute: async () => undefined,
    isExecutionRunning: false,
  });
  return (
    <ResultsViewContext.Provider value={api}>
      <ResultsViewControl />
      <output data-testid="rows">{api.visibleRows.filter((row) => row < 4).join(",")}</output>
      <table>
        <tbody>{api.visibleRows.length === 0 && <ResultsViewEmpty columnCount={1} />}</tbody>
      </table>
    </ResultsViewContext.Provider>
  );
}

const renderBoard = (entries: FeedbackEntry[], board?: EvaluationResults) => {
  const answer = { entries };
  const fetch: typeof globalThis.fetch = async () =>
    Response.json({ result: { data: { entries: answer.entries, isTruncated: false } } });
  const client = experimentApi.createClient({ links: [httpLink({ url: TRPC_URL, fetch })] });
  const queryClient = new QueryClient();
  const rendered = renderWithDesignSystem(
    <ReviewHost>
      <experimentApi.Provider client={client} queryClient={queryClient}>
        <ResultFeedbackScope projectId="p" experimentId="x" runId="run-1" storedOnly={false}>
          <Board board={board} />
        </ResultFeedbackScope>
      </experimentApi.Provider>
    </ReviewHost>,
  );
  return {
    ...rendered,
    /** The list answers with these from now on, and is asked again. */
    answerWith: (next: FeedbackEntry[]) => {
      answer.entries = next;
      return queryClient.invalidateQueries();
    },
  };
};

const open = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByTestId("results-view-trigger"));
const choose = async (user: ReturnType<typeof userEvent.setup>, testId: string) => {
  await open(user);
  await user.click(await screen.findByTestId(testId));
};
const shownRows = () => screen.getByTestId("rows").textContent;

describe("The results filter menu with verdicts", () => {
  beforeEach(() => useEvaluationsV3Store.getState().reset());
  afterEach(cleanup);

  /** @scenario "The review choices appear only once someone left a verdict" */
  it("offers no review while nobody left a verdict, and offers it with counts after", async () => {
    const user = userEvent.setup();
    const { unmount } = renderBoard([]);
    await open(user);
    expect(await screen.findByTestId("results-view-status-all")).toBeInTheDocument();
    expect(screen.queryByTestId("results-view-review-bad")).not.toBeInTheDocument();
    unmount();

    renderBoard([verdict(1, "down", "sam"), verdict(2, "up", "me")]);
    await open(user);
    await waitFor(() =>
      expect(screen.getByTestId("results-view-review-bad")).toHaveTextContent("Marked bad (1)"),
    );
    expect(screen.getByTestId("results-view-review-good")).toHaveTextContent("Marked good (1)");
    expect(screen.getByTestId("results-view-review-unreviewed")).toHaveTextContent(
      "Not reviewed (2)",
    );
    expect(screen.queryByTestId("results-view-reviewer-any")).not.toBeInTheDocument();
  });

  /** @scenario "Showing the rows marked bad, by one person" */
  it("shows the rows one person marked bad and names them on the trigger", async () => {
    const user = userEvent.setup();
    renderBoard([verdict(1, "down", "sam"), verdict(2, "down", "kim"), verdict(3, "up", "sam")]);
    await open(user);
    await screen.findByTestId("results-view-review-bad");
    await user.click(screen.getByTestId("results-view-review-bad"));
    expect(shownRows()).toBe("1,2");

    await choose(user, "results-view-reviewer-sam");

    expect(shownRows()).toBe("1");
    expect(screen.getByTestId("results-view-trigger")).toHaveAccessibleName(
      "Filter and sort results, Marked bad by sam, 1 of 4",
    );
    await user.click(screen.getByTestId("results-view-clear"));
    expect(shownRows()).toBe("0,1,2,3");
  });

  /** @scenario "Showing the rows marked bad, by one person" */
  it("forgets the person when the review is turned off and on again", async () => {
    const user = userEvent.setup();
    renderBoard([verdict(1, "down", "sam"), verdict(2, "down", "kim")]);
    await open(user);
    await user.click(await screen.findByTestId("results-view-review-bad"));
    await choose(user, "results-view-reviewer-sam");
    expect(shownRows()).toBe("1");

    await choose(user, "results-view-review-any");
    await choose(user, "results-view-review-bad");

    expect(shownRows()).toBe("1,2");
  });

  /** @scenario "The review choices appear only once someone left a verdict" */
  it("keeps the review choices while a review is on though no verdicts are left", async () => {
    const user = userEvent.setup();
    const board = renderBoard([verdict(1, "down", "sam")]);
    await open(user);
    await user.click(await screen.findByTestId("results-view-review-bad"));
    expect(shownRows()).toBe("1");

    await board.answerWith([]);

    await open(user);
    await waitFor(() => expect(screen.getByTestId("results-view-review-any")).toBeInTheDocument());
    await user.click(screen.getByTestId("results-view-review-any"));
    expect(shownRows()).toBe("0,1,2,3");
  });

  /** @scenario "A review that matches no row says so, not that no row failed" */
  it("says no row matches the filter when the review leaves no failed row", async () => {
    const user = userEvent.setup();
    const failing: EvaluationResults = {
      ...results,
      evaluatorResults: { a: { e1: rows.map(() => ({ status: "processed", passed: false })) } },
    };
    renderBoard([verdict(1, "down", "sam")], failing);
    await open(user);
    await user.click(await screen.findByTestId("results-view-status-failed"));
    await choose(user, "results-view-review-good");

    expect(await screen.findByTestId("results-view-empty")).toHaveTextContent(
      "No rows match this filter",
    );
  });
});

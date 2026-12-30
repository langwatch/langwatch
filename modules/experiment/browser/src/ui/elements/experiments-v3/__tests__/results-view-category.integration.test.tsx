/**
 * The category choices of the results filter menu, on the real hook and feedback list.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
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

const verdict = (
  row: number,
  verdict: "up" | "down",
  by: string,
  category: string | null = null,
): FeedbackEntry => ({
  id: `fb-${row}-${by}`,
  rowIndex: row,
  targetId: "a",
  traceId: `a-${row}`,
  runId: "run-1",
  verdict,
  comment: null,
  category,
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

const renderBoard = ({
  entries,
  categories,
  board,
  queryClient = new QueryClient(),
  answer = { entries, categories },
}: {
  entries: FeedbackEntry[];
  categories: string[];
  board?: EvaluationResults;
  queryClient?: QueryClient;
  /** What the list answers with; read on each fetch, so a test can change it. */
  answer?: { entries: FeedbackEntry[]; categories: string[] };
}) => {
  const fetch: typeof globalThis.fetch = async () =>
    Response.json({
      result: {
        data: { entries: answer.entries, categories: answer.categories, isTruncated: false },
      },
    });
  const client = experimentApi.createClient({ links: [httpLink({ url: TRPC_URL, fetch })] });
  return renderWithDesignSystem(
    <ReviewHost>
      <experimentApi.Provider client={client} queryClient={queryClient}>
        <ResultFeedbackScope projectId="p" experimentId="x" runId="run-1" storedOnly={false}>
          <Board board={board} />
        </ResultFeedbackScope>
      </experimentApi.Provider>
    </ReviewHost>,
  );
};

const open = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByTestId("results-view-trigger"));
/** Opens the menu once the verdicts are in: its counts, and what a pick filters, need them. */
const openLoaded = async (user: ReturnType<typeof userEvent.setup>) => {
  await open(user);
  await waitFor(() =>
    expect(screen.getByTestId("results-view-category-wrong tone")).toHaveTextContent(
      "Wrong tone (1)",
    ),
  );
};
const openLoaded2 = async (user: ReturnType<typeof userEvent.setup>, category: string) => {
  await open(user);
  await waitFor(() =>
    expect(screen.getByTestId(`results-view-category-${category}`)).toHaveTextContent(
      `${category} (1)`,
    ),
  );
};
const shownRows = () => screen.getByTestId("rows").textContent;

const ENTRIES = [
  verdict(0, "down", "sam", "Wrong tone"),
  verdict(1, "down", "kim", "Too long"),
  verdict(2, "up", "sam"),
];
const CATEGORIES = ["Too long", "Wrong tone"];

describe("The results filter menu with categories", () => {
  beforeEach(() => useEvaluationsV3Store.getState().reset());
  afterEach(cleanup);

  /** @scenario "The categories offered are the ones used in the experiment" */
  it("offers the experiment's categories and No category with counts", async () => {
    const user = userEvent.setup();
    renderBoard({ entries: ENTRIES, categories: CATEGORIES });
    await open(user);

    await waitFor(() =>
      expect(screen.getByTestId("results-view-category-wrong tone")).toHaveTextContent(
        "Wrong tone (1)",
      ),
    );
    expect(screen.getByTestId("results-view-category-too long")).toHaveTextContent("Too long (1)");
    expect(screen.getByTestId("results-view-category-none")).toHaveTextContent("No category (2)");
  });

  /** @scenario "The categories offered are the ones used in the experiment" */
  it("greys a category that would show no row of this run", async () => {
    const user = userEvent.setup();
    renderBoard({ entries: ENTRIES, categories: [...CATEGORIES, "Rude"] });
    await openLoaded(user);

    const rude = await screen.findByTestId("results-view-category-rude");
    expect(rude).toHaveTextContent("Rude (0)");
    expect(rude).toHaveAttribute("data-empty", "true");
    // The verdicts reach the menu after it opens, so the used category greys in only then.
    await waitFor(() =>
      expect(screen.getByTestId("results-view-category-too long")).toHaveAttribute(
        "data-empty",
        "false",
      ),
    );
  });

  /** @scenario "The categories offered are the ones used in the experiment" */
  it("offers no Category group while no category was used", async () => {
    const user = userEvent.setup();
    renderBoard({ entries: [verdict(1, "down", "sam")], categories: [] });
    await open(user);

    await screen.findByTestId("results-view-review-bad");
    expect(screen.queryByTestId("results-view-category-none")).not.toBeInTheDocument();
  });

  /** @scenario "Showing the rows in two categories" */
  it("shows the rows of both chosen categories and names them on the trigger", async () => {
    const user = userEvent.setup();
    renderBoard({ entries: ENTRIES, categories: CATEGORIES });
    await openLoaded(user);
    await user.click(screen.getByTestId("results-view-category-wrong tone"));
    expect(shownRows()).toBe("0");

    await user.click(screen.getByTestId("results-view-category-too long"));

    expect(shownRows()).toBe("0,1");
    expect(screen.getByTestId("results-view-trigger")).toHaveAccessibleName(
      "Filter and sort results, In Wrong tone or Too long, 2 of 4",
    );
    await user.click(screen.getByTestId("results-view-category-wrong tone"));
    expect(shownRows()).toBe("1");
    await user.click(screen.getByTestId("results-view-category-none"));
    expect(shownRows()).toBe("1,2,3");
  });

  /** @scenario "A category that matches no row says so" */
  it("says no row matches the filter when the category leaves no failed row", async () => {
    const user = userEvent.setup();
    const failing: EvaluationResults = {
      ...results,
      evaluatorResults: {
        a: { e1: rows.map((row) => ({ status: "processed", passed: row !== 2 })) },
      },
    };
    renderBoard({ entries: ENTRIES, categories: CATEGORIES, board: failing });
    await openLoaded(user);
    await user.click(await screen.findByTestId("results-view-status-failed"));
    await open(user);
    await user.click(await screen.findByTestId("results-view-category-wrong tone"));

    expect(await screen.findByTestId("results-view-empty")).toHaveTextContent(
      "No rows match this filter",
    );
  });

  /** @scenario "No category counts the rows of a run nobody rated" */
  it("counts every row under No category when the run has no verdicts", async () => {
    const user = userEvent.setup();
    renderBoard({ entries: [], categories: ["Wrong tone"] });
    await open(user);

    expect(await screen.findByTestId("results-view-category-none")).toHaveTextContent(
      "No category (4)",
    );
    await user.click(screen.getByTestId("results-view-category-none"));
    expect(shownRows()).toBe("0,1,2,3");
  });

  /** @scenario "A category named no-category is a different choice from No category" */
  it("keeps a category named no-category apart from No category", async () => {
    const user = userEvent.setup();
    renderBoard({
      entries: [verdict(0, "down", "sam", "no-category"), verdict(1, "up", "sam")],
      categories: ["no-category"],
    });
    await openLoaded2(user, "no-category");

    await user.click(screen.getByTestId("results-view-category-none"));

    expect(shownRows()).toBe("1,2,3");
    expect(screen.getByTestId("results-view-category-no-category")).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  /** @scenario "A chosen category stays offered once the experiment's list drops it" */
  it("keeps a chosen category ticked, and untickable, after the list stops holding it", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const answer = { entries: ENTRIES, categories: CATEGORIES };
    renderBoard({ entries: ENTRIES, categories: CATEGORIES, queryClient, answer });
    await openLoaded(user);
    await user.click(screen.getByTestId("results-view-category-wrong tone"));
    expect(shownRows()).toBe("0");

    answer.entries = [verdict(2, "up", "sam")];
    answer.categories = ["Too long"];
    await act(() => queryClient.invalidateQueries());

    await waitFor(() =>
      expect(screen.getByTestId("results-view-category-wrong tone")).toHaveTextContent(
        "Wrong tone (0)",
      ),
    );
    expect(screen.getByTestId("results-view-category-wrong tone")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByTestId("results-view-category-wrong tone"));
    expect(shownRows()).toBe("0,1,2,3");
  });

  /** @scenario "Rerun failed ignores the category and says so" */
  it("names any category on Rerun failed while a category is chosen", async () => {
    const user = userEvent.setup();
    const failing: EvaluationResults = {
      ...results,
      evaluatorResults: {
        a: { e1: rows.map((row) => ({ status: "processed", passed: row !== 1 })) },
      },
    };
    renderBoard({ entries: ENTRIES, categories: CATEGORIES, board: failing });
    await openLoaded(user);
    expect(await screen.findByTestId("results-view-rerun-failed")).not.toHaveTextContent(
      "any category",
    );

    await user.click(screen.getByTestId("results-view-category-wrong tone"));

    expect(screen.getByTestId("results-view-rerun-failed")).toHaveTextContent(
      "Rerun failed, any category (1)",
    );
  });
});

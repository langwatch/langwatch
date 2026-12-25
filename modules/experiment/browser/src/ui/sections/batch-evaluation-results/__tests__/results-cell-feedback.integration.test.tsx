/**
 * The results page's cell with people's verdicts: the thumbs and the marker sit beside the chips,
 * always in sight, and neither appears on a cell the run did not store for that target.
 * Spec: modules/experiment/specs/experiment-result-feedback.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { ResultFeedbackProvider } from "../../../../behavior/result-feedback-context.ts";
import type { ResultFeedbackHandle } from "../../../../behavior/use-result-feedback.ts";
import { type FeedbackEntry, indexFeedback } from "../../../../model/result-feedback.ts";
import type { BatchTargetOutput } from "../../batch-evaluation-results.types.ts";
import { BatchTargetCell } from "../../batch-results/batch-target-cell.tsx";
import { renderResultFeedback } from "../results-cell-feedback.tsx";

const entry = (overrides: Partial<FeedbackEntry> = {}): FeedbackEntry => ({
  id: "fb-1",
  rowIndex: 3,
  targetId: "target-1",
  traceId: "trace-1",
  runId: "run-1",
  verdict: "up",
  comment: null,
  category: null,
  author: { id: "user-me", name: "Me" },
  createdAt: Date.now(),
  updatedAt: Date.now(),
  isStoredInRun: true,
  isOwn: true,
  ...overrides,
});

const targetOutput = (overrides: Partial<BatchTargetOutput> = {}): BatchTargetOutput => ({
  targetId: "target-1",
  output: { response: "Hello" },
  cost: null,
  duration: null,
  error: null,
  traceId: "trace-1",
  evaluatorResults: [],
  hasOwnResult: true,
  ...overrides,
});

const handleOf = (entries: FeedbackEntry[]): ResultFeedbackHandle => ({
  index: indexFeedback({ entries, storedOnly: true }),
  categories: [],
  mayRate: true,
  readError: null,
  retryRead: vi.fn(),
  rate: vi.fn(async () => true),
  remove: vi.fn(async () => {}),
});

type CellInput = { output: BatchTargetOutput; handle: ResultFeedbackHandle };

const cellOf = ({ output, handle }: CellInput) => (
  <ResultFeedbackProvider value={handle}>
    <BatchTargetCell targetOutput={output} rowIndex={3} renderFeedback={renderResultFeedback} />
  </ResultFeedbackProvider>
);

const renderCell = (input: CellInput) => renderWithDesignSystem(cellOf(input));

const pointAtCell = () => fireEvent.pointerEnter(screen.getByTestId("target-cell-target-1"));

describe("results cell feedback", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
  });
  afterEach(cleanup);

  /** @scenario A thumb saves at once and opens the comment box */
  it("rates through the thumb beside the chips, naming the row and trace", async () => {
    const handle = handleOf([]);
    const user = userEvent.setup();
    renderCell({ output: targetOutput(), handle });

    await user.click(screen.getByTestId("feedback-down-target-1"));

    expect(handle.rate).toHaveBeenCalledWith({
      cell: { rowIndex: 3, targetId: "target-1", traceId: "trace-1" },
      verdict: "down",
      comment: undefined,
    });
  });

  /** @scenario A comment typed on one output is never saved on the output that replaces it */
  it("saves a typed comment on the run it was typed on when the page switches runs", async () => {
    const [first, second] = [handleOf([]), handleOf([])];
    const user = userEvent.setup();
    const { rerender } = renderCell({ output: targetOutput(), handle: first });
    await user.click(screen.getByTestId("feedback-up-target-1"));
    await user.type(await screen.findByRole("textbox", { name: /comment/i }), "About run A");

    rerender(cellOf({ output: targetOutput({ traceId: "trace-2" }), handle: second }));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());

    expect(second.rate).not.toHaveBeenCalled();
    expect(first.rate).toHaveBeenLastCalledWith({
      cell: { rowIndex: 3, targetId: "target-1", traceId: "trace-1" },
      verdict: "up",
      comment: "About run A",
    });
  });

  /** @scenario A category is saved with the verdict */
  it("saves the typed category with the verdict, naming the row and trace", async () => {
    const handle = handleOf([entry({ verdict: "up" })]);
    const user = userEvent.setup();
    renderCell({ output: targetOutput(), handle });

    await user.click(screen.getByTestId("feedback-up-target-1"));
    await user.type(await screen.findByRole("textbox", { name: /category/i }), "Too long");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(handle.rate).toHaveBeenLastCalledWith({
      cell: { rowIndex: 3, targetId: "target-1", traceId: "trace-1" },
      verdict: "up",
      comment: undefined,
      category: "Too long",
    });
  });

  /** @scenario The category box suggests the categories already used in the experiment */
  it("offers the experiment's categories in the box of a results cell", async () => {
    const user = userEvent.setup();
    renderCell({
      output: targetOutput(),
      handle: { ...handleOf([entry({ verdict: "up" })]), categories: ["Wrong tone"] },
    });

    await user.click(screen.getByTestId("feedback-up-target-1"));
    await screen.findByRole("textbox", { name: /category/i });

    expect(screen.getByRole("button", { name: "Use category Wrong tone" })).toBeInTheDocument();
  });

  /** @scenario The thumbs are in sight without pointing at the cell */
  it("shows both thumbs, outside the bar that only a hover reveals", () => {
    renderCell({ output: targetOutput(), handle: handleOf([]) });

    const up = screen.getByTestId("feedback-up-target-1");
    expect(screen.getByTestId("feedback-down-target-1")).toBeInTheDocument();
    expect(up.closest(".cell-action-btn")).toBeNull();
  });

  /** @scenario A reader without the annotation permission reads the verdicts but cannot rate */
  it("shows the counts in the marker to a reader who may not rate", () => {
    renderCell({ output: targetOutput(), handle: { ...handleOf([entry()]), mayRate: false } });

    expect(screen.getByRole("button", { name: "Feedback: 1 up" })).toBeInTheDocument();
    expect(screen.queryByTestId("feedback-up-target-1")).not.toBeInTheDocument();
  });

  /** @scenario The reader's own thumb is said once */
  it("lights the reader's own thumb and adds no marker until there is something to read", () => {
    renderCell({ output: targetOutput(), handle: handleOf([entry()]) });
    expect(screen.getByTestId("feedback-up-target-1")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("feedback-marker-target-1")).not.toBeInTheDocument();

    cleanup();
    renderCell({ output: targetOutput(), handle: handleOf([entry({ comment: "Why" })]) });
    expect(
      screen.getByRole("button", { name: "Feedback: 1 up, with comments" }),
    ).toBeInTheDocument();
  });

  /** @scenario A colleague's verdict is counted on the thumbs */
  it("counts everyone on the thumbs once a colleague has rated", () => {
    const colleague = entry({ id: "fb-2", verdict: "down", isOwn: false });
    renderCell({ output: targetOutput(), handle: handleOf([entry(), colleague]) });

    expect(screen.getByTestId("feedback-up-target-1")).toHaveTextContent("1");
    expect(screen.getByTestId("feedback-down-target-1")).toHaveTextContent("1");
    expect(screen.getByRole("button", { name: "Feedback: 1 up, 1 down" })).toBeInTheDocument();
  });

  /** @scenario The results page offers thumbs only on a cell the run stored for that target */
  it("offers neither thumbs nor marker when the run stored nothing for this target", () => {
    renderCell({ output: targetOutput({ hasOwnResult: false }), handle: handleOf([entry()]) });
    pointAtCell();

    expect(screen.queryByTestId("feedback-up-target-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("feedback-marker-target-1")).not.toBeInTheDocument();
  });

  /** @scenario A cell with no output, an error or a run in progress offers no thumbs */
  it("offers no thumbs on a failed cell", () => {
    renderCell({ output: targetOutput({ output: null, error: "boom" }), handle: handleOf([]) });
    pointAtCell();

    expect(screen.queryByTestId("feedback-up-target-1")).not.toBeInTheDocument();
  });

  it("draws nothing without a feedback scope", () => {
    renderWithDesignSystem(
      <BatchTargetCell
        targetOutput={targetOutput()}
        rowIndex={3}
        renderFeedback={renderResultFeedback}
      />,
    );
    pointAtCell();

    expect(screen.queryByTestId("feedback-up-target-1")).not.toBeInTheDocument();
  });
});

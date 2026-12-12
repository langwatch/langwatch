/**
 * The results page's cell with people's verdicts: the thumbs sit in its hover bar, the marker
 * beside the chips, and neither appears on a cell the run did not store for that target.
 * Spec: modules/experiment/specs/experiment-result-feedback.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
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
  mayRate: true,
  rate: vi.fn(async () => true),
  remove: vi.fn(async () => {}),
});

const renderCell = ({
  output,
  handle,
}: {
  output: BatchTargetOutput;
  handle: ResultFeedbackHandle;
}) =>
  renderWithDesignSystem(
    <ResultFeedbackProvider value={handle}>
      <BatchTargetCell targetOutput={output} rowIndex={3} renderFeedback={renderResultFeedback} />
    </ResultFeedbackProvider>,
  );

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
  it("rates through the thumb in the hover bar, naming the row and trace", async () => {
    const handle = handleOf([]);
    const user = userEvent.setup();
    renderCell({ output: targetOutput(), handle });

    pointAtCell();
    await user.click(screen.getByTestId("feedback-down-target-1"));

    expect(handle.rate).toHaveBeenCalledWith({
      cell: { rowIndex: 3, targetId: "target-1", traceId: "trace-1" },
      verdict: "down",
      comment: undefined,
    });
  });

  it("shows the marker with the verdict counts without pointing at the cell", () => {
    renderCell({ output: targetOutput(), handle: handleOf([entry()]) });

    expect(screen.getByRole("button", { name: "Feedback: 1 up" })).toBeInTheDocument();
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

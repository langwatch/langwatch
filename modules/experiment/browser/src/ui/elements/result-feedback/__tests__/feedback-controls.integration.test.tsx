/**
 * The thumbs and the marker on their own: what a press saves, what the box shows, how the keyboard
 * leaves it. Spec: modules/experiment/specs/experiment-result-feedback.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import type { FeedbackEntry } from "../../../../model/result-feedback.ts";
import { FeedbackMarker } from "../feedback-marker.tsx";
import { FeedbackThumbs } from "../feedback-thumbs.tsx";

/** jsdom has no IntersectionObserver, which the popover's positioning asks for. */
const stubIntersectionObserver = () =>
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

beforeEach(stubIntersectionObserver);

const entry = (overrides: Partial<FeedbackEntry>): FeedbackEntry => ({
  id: "fb-1",
  rowIndex: 0,
  targetId: "target-a",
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

const renderThumbs = (entries: FeedbackEntry[] = []) => {
  const onRate = vi.fn();
  const onRemove = vi.fn();
  const onOpenChange = vi.fn();
  renderWithDesignSystem(
    <FeedbackThumbs
      targetId="target-a"
      entries={entries}
      onRate={onRate}
      onRemove={onRemove}
      onOpenChange={onOpenChange}
    />,
  );
  return { onRate, onRemove, onOpenChange };
};

describe("FeedbackThumbs", () => {
  afterEach(cleanup);

  /** @scenario A thumb saves at once and opens the comment box */
  it("saves a pressed thumb at once and opens the comment box", async () => {
    const user = userEvent.setup();
    const { onRate, onOpenChange } = renderThumbs();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate).toHaveBeenCalledWith({ verdict: "down", comment: undefined });
    expect(await screen.findByRole("textbox", { name: /comment/i })).toBeVisible();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
  });

  it("names the action and marks the person's own thumb as pressed", () => {
    renderThumbs([entry({ verdict: "up" })]);

    expect(screen.getByRole("button", { name: /thumbs up/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: /thumbs down/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  /** @scenario Pressing the active thumb opens the comment box and keeps the verdict */
  it("opens the comment box on the active thumb without saving or deleting", async () => {
    const user = userEvent.setup();
    const { onRate, onRemove } = renderThumbs([entry({ verdict: "up", comment: "Good" })]);

    await user.click(screen.getByRole("button", { name: /thumbs up/i }));

    expect(await screen.findByRole("textbox", { name: /comment/i })).toHaveValue("Good");
    expect(onRate).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("keeps the comment when the person switches thumb", async () => {
    const user = userEvent.setup();
    const { onRate } = renderThumbs([entry({ verdict: "up", comment: "Good" })]);

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate).toHaveBeenCalledWith({ verdict: "down", comment: "Good" });
  });

  it("saves the typed comment and closes the box, returning focus to the thumb", async () => {
    const user = userEvent.setup();
    const { onRate } = renderThumbs([entry({ verdict: "up" })]);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    const box = await screen.findByRole("textbox", { name: /comment/i });

    await user.type(box, "Too long");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onRate).toHaveBeenCalledWith({ verdict: "up", comment: "Too long" });
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /thumbs up/i })).toHaveFocus();
  });

  /** @scenario Removing a verdict is a button in the comment box */
  it("removes the person's own verdict only from the box", async () => {
    const user = userEvent.setup();
    const own = entry({ verdict: "up" });
    const { onRemove } = renderThumbs([own]);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));

    await user.click(await screen.findByRole("button", { name: "Remove" }));

    expect(onRemove).toHaveBeenCalledWith(own);
  });

  /** @scenario Escape closes the comment box and leaves the expanded cell open */
  it("closes the box on Escape and tells the cell it is no longer open", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderThumbs([entry({ verdict: "up" })]);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    await screen.findByRole("textbox", { name: /comment/i });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe("FeedbackMarker", () => {
  afterEach(cleanup);

  const renderMarker = ({ entries, mayRate }: { entries: FeedbackEntry[]; mayRate: boolean }) =>
    renderWithDesignSystem(
      <FeedbackMarker
        targetId="target-a"
        entries={entries}
        mayRate={mayRate}
        onRate={vi.fn()}
        onRemove={vi.fn()}
      />,
    );

  it("renders nothing while the cell has no feedback", () => {
    renderMarker({ entries: [], mayRate: true });

    expect(screen.queryByTestId("feedback-marker-target-a")).not.toBeInTheDocument();
  });

  /** @scenario A reader without the annotation permission reads the verdicts but cannot rate */
  it("opens a read-only list of colleagues' verdicts for a reader who may not rate", async () => {
    const user = userEvent.setup();
    renderMarker({
      entries: [
        entry({ id: "a", isOwn: false, comment: "Too curt", author: { id: "u2", name: "Ana" } }),
        entry({ id: "b", isOwn: false, verdict: "down", author: null }),
      ],
      mayRate: false,
    });

    await user.click(screen.getByRole("button", { name: "Feedback: 1 up, 1 down, with comments" }));

    expect(await screen.findByText("Ana")).toBeVisible();
    expect(screen.getByText("Too curt")).toBeVisible();
    expect(screen.getByText("Deleted user")).toBeVisible();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });
});

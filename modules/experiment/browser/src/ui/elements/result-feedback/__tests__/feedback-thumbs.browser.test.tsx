/**
 * Real-Chromium checks of the thumbs popover: keyboard focus after Save and Remove, and the
 * cell's own Escape handling. jsdom cannot show either.
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { useEscapeKey } from "@langwatch/design-system/use-escape-key";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { useTableKeyboardNavigation } from "../../../../behavior/dataset/use-table-keyboard-navigation.ts";
import type { FeedbackEntry } from "../../../../model/result-feedback.ts";
import { FeedbackThumbs } from "../feedback-thumbs.tsx";
import { useEscapeHold } from "../use-escape-hold.ts";

const entryOf = (verdict: FeedbackEntry["verdict"]): FeedbackEntry => ({
  id: "own-1",
  rowIndex: 0,
  targetId: "target-a",
  traceId: "trace-1",
  runId: "run-1",
  verdict,
  comment: null,
  category: null,
  author: { id: "me", name: "Me" },
  createdAt: Date.now(),
  updatedAt: Date.now(),
  isStoredInRun: true,
  isOwn: true,
});

type RateCall = { verdict: FeedbackEntry["verdict"]; comment: string | undefined };

function Harness({
  rates = [],
  withGrid = false,
  selectOnClick = false,
}: {
  rates?: RateCall[];
  withGrid?: boolean;
  /** Like the table cell: a click inside it, portalled content included, selects the cell. */
  selectOnClick?: boolean;
}) {
  const [entries, setEntries] = useState<FeedbackEntry[]>([]);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(true);
  const isHeld = useEscapeHold(isFeedbackOpen);
  const [selected, setSelected] = useState<{ row: number; columnId: string } | undefined>(
    withGrid ? { row: 0, columnId: "target.target-a" } : undefined,
  );
  useTableKeyboardNavigation({
    datasetColumns: [],
    targets: [{ id: "target-a" }, { id: "target-b" }],
    displayRowCount: 2,
    editingCell: undefined,
    selectedCell: selected,
    setSelectedCell: setSelected,
    setEditingCell: () => undefined,
    toggleRowSelection: () => undefined,
  });
  useEscapeKey({ enabled: isExpanded && !isHeld, onEscape: () => setIsExpanded(false) });
  return (
    <div
      role="presentation"
      onClick={() => {
        if (selectOnClick) setSelected({ row: 0, columnId: "target.target-a" });
      }}
    >
      <span data-testid="selected">{selected ? "yes" : "no"}</span>
      <span data-testid="expanded">{String(isExpanded)}</span>
      <FeedbackThumbs
        targetId="target-a"
        entries={entries}
        onRate={async ({ verdict, comment }) => {
          rates.push({ verdict, comment });
          await new Promise((resolve) => setTimeout(resolve, 150));
          setEntries([entryOf(verdict)]);
          return true;
        }}
        onRemove={() => setEntries([])}
        onOpenChange={setIsFeedbackOpen}
      />
      <button type="button" data-testid="after">
        after
      </button>
    </div>
  );
}

afterEach(() => cleanup());

describe("feedback thumbs in real Chromium", () => {
  describe("when focus leaves the open popover", () => {
    /** @scenario Tabbing out of the comment box leaves focus where the person went */
    it("leaves focus on the control Tab moved to", async () => {
      renderWithDesignSystem(<Harness />);
      await userEvent.click(screen.getByTestId("feedback-up-target-a"));
      await screen.findByTestId("feedback-panel");

      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

      await waitFor(() => expect(screen.queryByTestId("feedback-panel")).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(document.activeElement).toBe(screen.getByTestId("after"));
    });
  });

  describe("when the popover is closed with Save", () => {
    /** @scenario Tab leaves the thumbs after Save or Remove while a table cell is selected */
    it("lets Tab move on to the next control", async () => {
      renderWithDesignSystem(<Harness withGrid />);
      screen.getByTestId("feedback-up-target-a").focus();
      await userEvent.keyboard("{Enter}");
      await screen.findByTestId("feedback-panel");
      await userEvent.keyboard("{Tab}{Enter}");
      await waitFor(() => expect(screen.queryByTestId("feedback-panel")).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(document.activeElement).toBe(screen.getByTestId("feedback-up-target-a"));
      await userEvent.tab();
      expect(document.activeElement).toBe(screen.getByTestId("feedback-down-target-a"));
      await userEvent.tab();
      expect(document.activeElement).toBe(screen.getByTestId("after"));
    });
  });

  describe("when the popover is closed with Remove", () => {
    /** @scenario Tab leaves the thumbs after Save or Remove while a table cell is selected */
    it("lets Tab move on to the next control", async () => {
      renderWithDesignSystem(<Harness withGrid />);
      screen.getByTestId("feedback-up-target-a").focus();
      await userEvent.keyboard("{Enter}");
      await screen.findByTestId("feedback-panel");
      await waitFor(() => expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled());
      await userEvent.click(screen.getByRole("button", { name: "Remove" }));
      await waitFor(() => expect(screen.queryByTestId("feedback-panel")).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 500));
      await userEvent.tab();
      expect(document.activeElement).toBe(screen.getByTestId("feedback-down-target-a"));
    });
  });

  describe("when the popover is closed by clicking Save or Remove with no cell selected", () => {
    /** @scenario Clicking inside the feedback popover never selects the table cell */
    it.each(["Save", "Remove"])("%s leaves the grid unselected and Tab free", async (name) => {
      renderWithDesignSystem(<Harness selectOnClick />);
      screen.getByTestId("feedback-up-target-a").focus();
      await userEvent.keyboard("{Enter}");
      await screen.findByTestId("feedback-panel");
      await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
      await userEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(screen.queryByTestId("feedback-panel")).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(screen.getByTestId("selected")).toHaveTextContent("no");
      const stops: (Element | null)[] = [];
      for (let step = 0; step < 5; step += 1) {
        await userEvent.tab();
        stops.push(document.activeElement);
      }
      expect(stops).toContain(screen.getByTestId("after"));
      expect(screen.getByTestId("selected")).toHaveTextContent("no");
    });
  });

  describe("when Escape closes the popover of an expanded cell", () => {
    /** @scenario Escape closes only the popover of an expanded cell */
    it("leaves the expanded cell open", async () => {
      renderWithDesignSystem(<Harness />);
      screen.getByTestId("feedback-up-target-a").focus();
      await userEvent.keyboard("{Enter}");
      await screen.findByTestId("feedback-panel");
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("feedback-panel")).toBeNull());
      expect(screen.getByTestId("expanded")).toHaveTextContent("true");
    });
  });

  describe("when the popover is dismissed by a click away with a typed comment", () => {
    /** @scenario A typed comment is saved when the popover is dismissed by a click away */
    it("saves the comment", async () => {
      const rates: RateCall[] = [];
      renderWithDesignSystem(<Harness rates={rates} />);
      screen.getByTestId("feedback-up-target-a").focus();
      await userEvent.keyboard("{Enter}");
      await screen.findByTestId("feedback-panel");
      await waitFor(() => expect(screen.getByTestId("feedback-own-label")).toBeVisible());
      await userEvent.type(screen.getByLabelText("Comment on this output"), "refund please");
      await userEvent.click(screen.getByTestId("after"));
      await waitFor(() =>
        expect(rates.at(-1)).toEqual({ verdict: "up", comment: "refund please" }),
      );
    });
  });

  describe("when the control goes away with its popover open and a typed comment", () => {
    /** @scenario A typed comment is saved when the control goes away with its popover open */
    it("saves the comment", async () => {
      const rates: RateCall[] = [];
      const { unmount } = renderWithDesignSystem(<Harness rates={rates} />);
      screen.getByTestId("feedback-up-target-a").focus();
      await userEvent.keyboard("{Enter}");
      await screen.findByTestId("feedback-panel");
      await waitFor(() => expect(screen.getByTestId("feedback-own-label")).toBeVisible());
      await userEvent.type(screen.getByLabelText("Comment on this output"), "gone with the row");
      unmount();
      expect(rates.at(-1)).toEqual({ verdict: "up", comment: "gone with the row" });
    });
  });
});

/**
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useTableKeyboardNavigation } from "../../dataset/use-table-keyboard-navigation.ts";

const press = (key: string) =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

describe("given a table showing only some rows", () => {
  describe("when an arrow key moves between rows", () => {
    /** @scenario "Keyboard navigation moves between visible rows only" */
    it("steps over the hidden rows", () => {
      const setSelectedCell = vi.fn();
      renderHook(() =>
        useTableKeyboardNavigation({
          datasetColumns: [{ id: "question" }],
          targets: [],
          displayRowCount: 10,
          rowOrder: [3, 7],
          editingCell: undefined,
          selectedCell: { row: 3, columnId: "question" },
          setSelectedCell,
          setEditingCell: vi.fn(),
          toggleRowSelection: vi.fn(),
        }),
      );

      press("ArrowDown");
      expect(setSelectedCell).toHaveBeenLastCalledWith({ row: 7, columnId: "question" });
    });

    /** @scenario "Keyboard navigation moves between visible rows only" */
    it("stops at the first and last shown row", () => {
      const setSelectedCell = vi.fn();
      renderHook(() =>
        useTableKeyboardNavigation({
          datasetColumns: [{ id: "question" }],
          targets: [],
          displayRowCount: 10,
          rowOrder: [3, 7],
          editingCell: undefined,
          selectedCell: { row: 3, columnId: "question" },
          setSelectedCell,
          setEditingCell: vi.fn(),
          toggleRowSelection: vi.fn(),
        }),
      );

      press("ArrowUp");
      expect(setSelectedCell).not.toHaveBeenCalled();
    });
  });

  describe("when the selected cell's row has been filtered out", () => {
    const stepFromHiddenRow = (key: string) => {
      const setSelectedCell = vi.fn();
      renderHook(() =>
        useTableKeyboardNavigation({
          datasetColumns: [{ id: "question" }],
          targets: [],
          displayRowCount: 10,
          rowOrder: [3, 7],
          editingCell: undefined,
          selectedCell: { row: 5, columnId: "question" },
          setSelectedCell,
          setEditingCell: vi.fn(),
          toggleRowSelection: vi.fn(),
        }),
      );
      press(key);
      return setSelectedCell;
    };

    /** @scenario "Keyboard navigation moves between visible rows only" */
    it("snaps to the first shown row going down and the last going up", () => {
      expect(stepFromHiddenRow("ArrowDown")).toHaveBeenLastCalledWith({
        row: 3,
        columnId: "question",
      });
      expect(stepFromHiddenRow("ArrowUp")).toHaveBeenLastCalledWith({
        row: 7,
        columnId: "question",
      });
    });
  });
});

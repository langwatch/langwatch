import { createTable, getCoreRowModel } from "@tanstack/react-table";
/**
 * The virtualized body when a results filter shows fewer rows than the dataset.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const virtualizer = vi.hoisted(() => ({ count: -1 }));

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    virtualizer.count = count;
    const items = Array.from({ length: count }, (_, index) => ({
      index,
      start: index * 160,
      end: (index + 1) * 160,
    }));
    return { getVirtualItems: () => items, getTotalSize: () => count * 160 + 320 };
  },
}));

vi.mock("../../../elements/dataset/table-cell.tsx", () => ({
  TableCell: () => <td aria-label="cell" />,
}));

import type { DatasetTableRowData } from "../../../../model/dataset/dataset-table-context.tsx";
import { VirtualizedTableBody } from "../virtualized-table-body.tsx";

const table = createTable<DatasetTableRowData>({
  data: Array.from({ length: 151 }, (_, rowIndex) => ({ rowIndex, dataset: {}, isEmpty: false })),
  columns: [],
  state: {
    columnPinning: { left: [], right: [] },
    columnVisibility: {},
    columnOrder: [],
  },
  onStateChange: () => {},
  renderFallbackValue: null,
  getCoreRowModel: getCoreRowModel(),
});
const rowAt = (index: number) => table.getRow(String(index));

describe("VirtualizedTableBody with a filter", () => {
  afterEach(cleanup);

  /** @scenario "The virtualized body renders only the filtered rows" */
  it("sizes the virtualizer to the shown rows and keeps dataset indices", () => {
    const rows = [rowAt(3), rowAt(7), rowAt(150)];
    const { container } = render(
      <table>
        <tbody>
          <VirtualizedTableBody
            rows={rows}
            scrollContainer={document.createElement("div")}
            columnCount={1}
            selectedRows={new Set([7])}
            activeDatasetId="d"
            isLoading={false}
            shouldVirtualize
            disableVirtualization={false}
          />
        </tbody>
      </table>,
    );

    expect(virtualizer.count).toBe(3);
    const shown = Array.from(container.querySelectorAll("tr[data-index]"));
    expect(shown.map((tr) => tr.getAttribute("data-index"))).toEqual(["3", "7", "150"]);
    expect(shown[1]?.getAttribute("data-selected")).toBe("true");
    const padding = container.querySelectorAll("tr:not([data-index]) td");
    expect(padding).toHaveLength(1);
    expect((padding[0] as HTMLElement).style.height).toBe("320px");
  });
});

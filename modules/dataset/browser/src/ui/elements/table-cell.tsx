import type { DatasetColumnType } from "@langwatch/dataset-contract";
import { Skeleton, VStack } from "@langwatch/design-system/primitives";
import { type Cell, flexRender, type RowData } from "@tanstack/react-table";

import { type DatasetTableRowData, useDatasetTable } from "../../model/dataset-table-context.tsx";
import { EditableCell } from "./editable-cell.tsx";

/**
 * How a column behaves in the shared dataset table. "dataset" cells are
 * editable via EditableCell; "checkbox" toggles row selection; anything else
 * (e.g. the workbench's "target" columns) renders through flexRender.
 */
export type DatasetTableColumnType = "checkbox" | "dataset" | "target" | "comparison";

declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    columnType?: DatasetTableColumnType;
    columnId?: string;
    /** The name a header shows; also its hover title when the name is cut short. */
    columnName?: string;
    /** Draws the filter funnel after the name (the dataset page). */
    hasFilterControl?: boolean;
    dataType?: DatasetColumnType; // The actual data type (string, json, list, etc.)
    /** What the checkbox column draws and changes; read by its one stable cell and header. */
    rowSelection?: {
      selectedRows: Set<number>;
      allSelected: boolean;
      onToggleRow: (row: number) => void;
      onToggleAll: () => void;
    };
    /**
     * The column sits at a fixed pixel width rather than sharing the flexible
     * remainder, and takes no resize handle. The selection checkbox column is
     * the case this exists for.
     */
    isFixedWidth?: boolean;
  }
}

type TableCellProps<TData extends DatasetTableRowData> = {
  cell: Cell<TData, unknown>;
  rowIndex: number;
  activeDatasetId: string;
  isLoading?: boolean;
};

/** Brings the selected cell into view when the keyboard moves it past the grid's edge. */
const scrollIntoViewNearest = (node: HTMLTableCellElement | null) => {
  node?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
};

/**
 * Renders a single table cell with selection and interaction support.
 * Handles click/double-click for selection/editing, and applies visual styles.
 */
export const TableCell = <TData extends DatasetTableRowData>({
  cell,
  rowIndex,
  activeDatasetId,
  isLoading,
}: TableCellProps<TData>) => {
  const { selectedCell, setSelectedCell, setEditingCell, toggleRowSelection, renderRowAction } =
    useDatasetTable();

  const meta = cell.column.columnDef.meta;
  const lastCellId = cell.row.getVisibleCells().at(-1)?.id;
  const rowAction = renderRowAction && lastCellId === cell.id ? renderRowAction(rowIndex) : null;
  const floatingAction = rowAction ? <span data-row-action="">{rowAction}</span> : null;

  if (!meta?.columnType || !meta.columnId) {
    return (
      <td key={cell.id} style={floatingAction ? { position: "relative" } : undefined}>
        {flexRender(cell.column.columnDef.cell, cell.getContext())}
        {floatingAction}
      </td>
    );
  }

  const { columnId, columnType, dataType } = meta;

  const isSelected = selectedCell?.row === rowIndex && selectedCell?.columnId === columnId;

  const handleSelect = () => {
    setSelectedCell({ row: rowIndex, columnId });
  };

  const handleActivate = () => {
    if (columnType === "dataset") {
      setSelectedCell({ row: rowIndex, columnId });
      setEditingCell({ row: rowIndex, columnId });
    } else if (columnType === "checkbox") {
      toggleRowSelection(rowIndex);
    }
  };

  const selectedRef = isSelected ? scrollIntoViewNearest : undefined;

  const selectedStyles = {
    outline: isSelected ? "2px solid var(--chakra-colors-blue-emphasized)" : "none",
    outlineOffset: "-1px",
    position: isSelected || floatingAction ? ("relative" as const) : void 0,
    zIndex: isSelected ? 5 : void 0,
    height: "100%",
  };

  if (isLoading && columnType !== "checkbox") {
    return (
      <td key={cell.id}>
        <VStack align="stretch" gap={1}>
          <Skeleton height="14px" width="100%" />
          <Skeleton height="14px" width="100%" />
          <Skeleton height="14px" width="80%" />
        </VStack>
      </td>
    );
  }

  if (columnType === "dataset") {
    const cellValue = cell.getValue();

    return (
      <td
        key={cell.id}
        ref={selectedRef}
        onClick={handleSelect}
        onDoubleClick={handleActivate}
        style={selectedStyles}
      >
        <EditableCell
          value={typeof cellValue === "string" ? cellValue : ""}
          row={rowIndex}
          columnId={columnId}
          datasetId={activeDatasetId}
          dataType={dataType}
        />
        {floatingAction}
      </td>
    );
  }

  return (
    <td
      key={cell.id}
      ref={selectedRef}
      onClick={handleSelect}
      onDoubleClick={handleActivate}
      style={{
        ...selectedStyles,
        verticalAlign: "top",
      }}
    >
      {flexRender(cell.column.columnDef.cell, cell.getContext())}
      {floatingAction}
    </td>
  );
};

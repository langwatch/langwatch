/** The rows "Add to Dataset" is about to add: checked, edited in place, under the columns. */
import type { DatasetColumns, DatasetRecordEntry } from "@langwatch/dataset-contract";
import {
  Box,
  Button,
  Center,
  Field,
  HStack,
  Spacer,
  VStack,
} from "@langwatch/design-system/primitives";
import type { RefObject } from "react";
import { ErrorBoundary } from "react-error-boundary";
import { Edit2 } from "react-feather";

import { DatasetImagePreviewTable } from "./dataset-image-preview-table.tsx";

export function DatasetRowsPreview({
  rowData,
  columns,
  onEditColumns,
  onRowDataChange,
  paragraph = "Those are the rows that are going to be added, double click a cell to edit it",
  editorPortalRef,
}: {
  rowData: DatasetRecordEntry[];
  columns: DatasetColumns;
  onEditColumns: () => void;
  onRowDataChange: (entries: DatasetRecordEntry[]) => void;
  paragraph?: string | undefined;
  /** Portal target for the floating cell editor when hosted in a drawer. */
  editorPortalRef?: RefObject<HTMLDivElement | null> | undefined;
}) {
  // The table's row contract is `isSelected`; entries keep the `selected` the submit filters by.
  const previewRows = rowData.map((row) => ({ ...row, isSelected: !!row.selected }));
  const changeRow = (rowIndex: number, change: Record<string, unknown>) =>
    onRowDataChange(
      rowData.map((row, index) => (index === rowIndex ? { ...row, ...change } : row)),
    );

  return (
    <VStack align="start" width="full" minWidth={0} height="full">
      <HStack width="full" align="end">
        <Field.Root width="auto">
          <VStack align="start">
            <Field.Label margin={0}>Preview</Field.Label>
            <Field.HelperText margin={0} textStyle="bodySm">
              {paragraph}
            </Field.HelperText>
          </VStack>
        </Field.Root>
        <Spacer />
        <Button size="sm" colorPalette="blue" variant="outline" onClick={onEditColumns}>
          <Edit2 height={16} /> Edit Columns
        </Button>
      </HStack>
      <Box width="full" display="block" paddingTop={2}>
        <ErrorBoundary
          fallback={
            <Center width="full" height="full">
              Error rendering the dataset, please refresh the page
            </Center>
          }
        >
          <DatasetImagePreviewTable
            rows={previewRows}
            columns={columns}
            maxColumns={50}
            maxHeight="400px"
            isSelectable
            onToggleRow={(rowIndex, isSelected) => changeRow(rowIndex, { selected: isSelected })}
            onToggleAll={(isSelected) =>
              onRowDataChange(rowData.map((row) => ({ ...row, selected: isSelected })))
            }
            onCellEdit={(rowIndex, columnName, value) =>
              changeRow(rowIndex, { [columnName]: value })
            }
            {...(editorPortalRef ? { editorPortalRef } : {})}
          />
        </ErrorBoundary>
      </Box>
    </VStack>
  );
}

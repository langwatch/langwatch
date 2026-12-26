/**
 * "Add to Dataset" for rows another screen holds: which value fills which column, and the rows.
 * @see modules/trace/specs/add-rows-to-dataset.feature
 */
import type { DatasetColumns, DatasetRecordEntry } from "@langwatch/dataset-contract";
import {
  Box,
  Field,
  Grid,
  HStack,
  NativeSelect,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Fragment, type RefObject } from "react";
import { ArrowRight } from "react-feather";

import type { ColumnValues } from "../../../model/dataset/row-values.ts";
import { DatasetRowsPreview } from "../../blocks/dataset/dataset-rows-preview.tsx";

export function RowValuesMapping({
  names,
  columns,
  columnValues,
  rowData,
  onPick,
  onEditColumns,
  onRowDataChange,
  editorPortalRef,
}: {
  /** The names of the values the rows hold. */
  names: readonly string[];
  columns: DatasetColumns;
  columnValues: ColumnValues;
  rowData: DatasetRecordEntry[];
  onPick: (pick: { column: string; name: string }) => void;
  onEditColumns: () => void;
  onRowDataChange: (entries: DatasetRecordEntry[]) => void;
  editorPortalRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <Box width="full" paddingY={4}>
      <HStack width="full" gap="16" align="start">
        <VStack align="start" maxWidth="50%" gap={4}>
          <Field.Root width="full">
            <Field.Label margin={0}>Mapping</Field.Label>
          </Field.Root>
          <Grid width="full" templateColumns="1fr auto 1fr" alignItems="center" gap={2}>
            {columns.map(({ name: column }) => (
              <Fragment key={column}>
                <NativeSelect.Root width="full" minWidth="160px">
                  <NativeSelect.Field
                    aria-label={`Value for ${column}`}
                    value={columnValues[column] ?? ""}
                    onChange={(event) => onPick({ column, name: event.target.value })}
                  >
                    <option value="">Leave empty</option>
                    {names.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
                <ArrowRight style={{ flexShrink: 0 }} />
                <Text flexShrink={0} whiteSpace="nowrap">
                  {column}
                </Text>
              </Fragment>
            ))}
          </Grid>
        </VStack>
        <DatasetRowsPreview
          rowData={rowData}
          columns={columns}
          onEditColumns={onEditColumns}
          onRowDataChange={onRowDataChange}
          editorPortalRef={editorPortalRef}
        />
      </HStack>
    </Box>
  );
}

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
import { nowInstant } from "@langwatch/time";
import type { DatasetRowValues } from "@langwatch/trace-client";
import { Fragment, type RefObject, useEffect, useRef, useState } from "react";
import { ArrowRight } from "react-feather";

import {
  type ColumnValues,
  columnValuesOf,
  entriesOfRows,
  valueNamesOf,
} from "../../../model/dataset/row-values.ts";
import { DatasetRowsPreview } from "../../blocks/dataset/dataset-rows-preview.tsx";

export function RowValuesMapping({
  rows,
  columns,
  rowData,
  onEditColumns,
  onRowDataChange,
  editorPortalRef,
}: {
  rows: readonly DatasetRowValues[];
  columns: DatasetColumns;
  rowData: DatasetRecordEntry[];
  onEditColumns: () => void;
  onRowDataChange: (entries: DatasetRecordEntry[]) => void;
  editorPortalRef: RefObject<HTMLDivElement | null>;
}) {
  const [picks, setPicks] = useState<ColumnValues>({});
  const names = valueNamesOf(rows);
  const columnValues = columnValuesOf({ columns, names, picks });
  const filledWith = useRef<string | undefined>(undefined);

  useEffect(() => {
    const filling = JSON.stringify([rows, columnValues]);
    if (filledWith.current === filling) return;
    filledWith.current = filling;
    onRowDataChange(entriesOfRows({ rows, columnValues, now: nowInstant().epochMilliseconds }));
  });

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
                    onChange={(event) =>
                      setPicks((held) => ({ ...held, [column]: event.target.value }))
                    }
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

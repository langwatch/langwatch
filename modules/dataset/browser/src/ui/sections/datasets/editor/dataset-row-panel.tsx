/**
 * One row read in full beside the grid: every column in dataset order, JSON indented, pictures
 * shown, a copy button per value. Read-only; the grid stays usable while it is open.
 */
import { attachmentDisplayName, type DatasetColumnType } from "@langwatch/dataset-contract";
import { ColumnTypeIcon } from "@langwatch/design-system/column-type-icon";
import { Drawer } from "@langwatch/design-system/drawer";
import { Box, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { ChevronDown, ChevronUp } from "lucide-react";

import { ROW_PANEL_WIDTH_KEY } from "../../../../behavior/datasets/editor/use-open-row.ts";
import type { EditorColumn, EditorRecord } from "../../../../behavior/use-dataset-editor-store.ts";
import { EMPTY_VALUE_LABEL } from "../../../../model/dataset-editor-copy.ts";
import { formatPanelValue } from "../../../../model/dataset-panel-json.ts";
import { CopyValueButton } from "../../../elements/copy-value-button.tsx";
import { AttachmentChip, readFilledValue } from "../../attachment-cell.tsx";
import { StoredObjectImage } from "../../stored-object/stored-object-image.tsx";

function FullValue({ value, type }: { value: string; type: DatasetColumnType }) {
  if (value === "") {
    return (
      <Text textStyle="bodySm" color="fg.muted">
        {EMPTY_VALUE_LABEL}
      </Text>
    );
  }
  if (type === "image" || type === "file") {
    const filled = readFilledValue({ value, columnType: type });
    if (filled?.kind === "image") {
      return <StoredObjectImage src={filled.src} maxHeight="240px" maxWidth="100%" expandable />;
    }
    if (filled?.kind === "file") {
      return <AttachmentChip href={filled.href} name={attachmentDisplayName(value)} />;
    }
  }
  const { formatted, isJson } = formatPanelValue(value);
  return (
    <Text
      textStyle="bodySm"
      whiteSpace="pre-wrap"
      overflowWrap="anywhere"
      fontFamily={isJson ? "mono" : undefined}
    >
      {formatted}
    </Text>
  );
}

export function DatasetRowPanel({
  title,
  record,
  columns,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  onClose,
  canClose,
}: {
  title: string;
  record: EditorRecord;
  columns: readonly EditorColumn[];
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  /** False while the cell editor owns Escape. */
  canClose: () => boolean;
}) {
  return (
    <Drawer
      open
      size="sm"
      resizable
      widthKey={ROW_PANEL_WIDTH_KEY}
      title={title}
      onClose={onClose}
      closeOnEscape={canClose}
      data-testid="dataset-row-panel"
      entityKey={record.id}
      headerTools={
        <HStack gap={0.5}>
          <Tooltip content="Previous row">
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="Previous row"
              disabled={!canPrevious}
              onClick={onPrevious}
            >
              <ChevronUp size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content="Next row">
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="Next row"
              disabled={!canNext}
              onClick={onNext}
            >
              <ChevronDown size={14} />
            </IconButton>
          </Tooltip>
        </HStack>
      }
    >
      <VStack align="stretch" gap={4}>
        {columns.map((column) => {
          const value = record[column.name] ?? "";
          return (
            <Box key={column.id} data-testid={`row-panel-value-${column.name}`}>
              <HStack gap={1} marginBottom={1}>
                <Box as="span" display="inline-flex" flexShrink={0}>
                  <ColumnTypeIcon type={column.type} />
                </Box>
                <Text textStyle="label" truncate minWidth={0}>
                  {column.name}
                </Text>
                {value !== "" && <CopyValueButton value={value} label={column.name} />}
              </HStack>
              <FullValue value={value} type={column.type} />
            </Box>
          );
        })}
      </VStack>
    </Drawer>
  );
}

/** The total the panel title reports, never below the rows this page already holds locally. */
export function rowPanelTotal({
  totalRecordCount,
  currentPage,
  pageSize,
  rowCount,
}: {
  totalRecordCount: number;
  currentPage: number;
  pageSize: number;
  rowCount: number;
}) {
  return Math.max(totalRecordCount, (currentPage - 1) * pageSize + rowCount);
}

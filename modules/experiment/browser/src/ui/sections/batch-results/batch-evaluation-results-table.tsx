import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  PopoverArrow,
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from "@langwatch/design-system/popover";
/**
 * BatchEvaluationResultsTable - Main table component for batch evaluation results
 */
import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Radio, RadioGroup } from "@langwatch/design-system/radio";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Columns3, HelpCircle, ListTree, Rows3, SlidersHorizontal } from "lucide-react";

import type { RowFocusRequest } from "../../../behavior/batch-evaluation-results/use-focused-row.ts";
import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import type { ResultField } from "../../../behavior/use-result-display-preferences.ts";
import {
  DEFAULT_ROW_HEIGHT,
  ROW_HEIGHT_OPTIONS,
  type RowHeight,
} from "../../../model/batch-evaluation-results.row-height.ts";
import { comparedRunsOf } from "../../../model/batch-evaluation-results.row-selection.ts";
import type {
  BatchDatasetColumn,
  BatchEvaluationData,
  ComparisonRunData,
} from "../batch-evaluation-results.types.ts";
import { ComparisonTable } from "./comparison-table.tsx";
import type {
  DescribeBatchCellFailure,
  RenderBatchEvaluatorResult,
  RenderDatasetImage,
  RenderResultFeedback,
  RenderTracePeek,
} from "./presentation.tsx";
import { SingleRunTable } from "./single-run-table.tsx";

type BatchEvaluationResultsTableProps = {
  /** Transformed batch evaluation data (single run mode) */
  data: BatchEvaluationData | null;
  /** Loading state */
  isLoading?: boolean;
  /** Hidden column names (controlled from parent) */
  hiddenColumns?: Set<string>;
  /** Callback when column visibility changes */
  onToggleColumn?: (columnName: string) => void;
  /** Comparison mode: multiple runs to display side by side */
  comparisonData?: ComparisonRunData[] | null;
  /** Target colors for when X-axis is "target" in charts */
  targetColors?: Record<string, string>;
  /** Whether to render target output values (default true) */
  showOutputs?: boolean;
  /** Whether to render evaluator score chips (default true) */
  showEvaluations?: boolean;
  /** Whether to render the cost/latency readout (default true) */
  showCostAndLatency?: boolean;
  /** How much of each cell's collapsed content to show (default "m") */
  rowHeight?: RowHeight;
  /** Disable virtualization (for tests) */
  disableVirtualization?: boolean;
  /** Group rows by this dataset-entry metadata key (comparison mode). */
  groupBy?: string | null;
  describeFailure?: DescribeBatchCellFailure;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
  renderTracePeek?: RenderTracePeek;
  renderFeedback?: RenderResultFeedback;
  onOpenTrace?: (traceId: string) => void;
  renderDatasetImage?: RenderDatasetImage;
  /** Sort and filter state shared with the export; absent draws no column controls. */
  rowView?: ResultRowViewControls;
  /** A single run's row to scroll to and highlight for a moment. */
  focusRow?: RowFocusRequest | null;
  /** The table is done with `focusRow`, so the page can drop it. */
  onFocusRowHandled?: () => void;
};

/**
 * Columns that should be hidden by default
 * Typically metadata columns like "id" that users rarely need to see
 */
export const DEFAULT_HIDDEN_COLUMNS = new Set(["id", "_id", "ID", "Id"]);

/**
 * Column visibility toggle button with popover menu
 * Exported for use in page header
 */
export type ColumnVisibilityButtonProps = {
  datasetColumns: BatchDatasetColumn[];
  hiddenColumns: Set<string>;
  onToggle: (columnName: string) => void;
};

export const ColumnVisibilityButton = ({
  datasetColumns,
  hiddenColumns,
  onToggle,
}: ColumnVisibilityButtonProps) => {
  return (
    <PopoverRoot>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" aria-label="Toggle column visibility">
          <Columns3 size={16} />
          Columns
        </Button>
      </PopoverTrigger>
      <PopoverContent width="200px">
        <PopoverArrow />
        <PopoverBody>
          {datasetColumns.map((col) => (
            <HStack key={col.name} paddingY={1}>
              <Checkbox
                checked={!hiddenColumns.has(col.name)}
                onCheckedChange={() => onToggle(col.name)}
              >
                <Text fontSize="sm">{col.name}</Text>
              </Checkbox>
            </HStack>
          ))}
        </PopoverBody>
      </PopoverContent>
    </PopoverRoot>
  );
};

const FIELD_LABELS: Record<ResultField, string> = {
  outputs: "Outputs",
  scores: "Scores",
  costAndLatency: "Latency and cost",
};

const FieldToggle = ({
  field,
  checked,
  onToggle,
}: {
  field: ResultField;
  checked: boolean;
  onToggle: (field: ResultField) => void;
}) => (
  <HStack paddingY={1}>
    <Checkbox checked={checked} onCheckedChange={() => onToggle(field)}>
      <Text fontSize="sm">{FIELD_LABELS[field]}</Text>
    </Checkbox>
  </HStack>
);

/**
 * Fields control — independent checkboxes for which target details render.
 */
export type FieldsButtonProps = {
  fields: Record<ResultField, boolean>;
  onToggle: (field: ResultField) => void;
};

export const FieldsButton = ({ fields, onToggle }: FieldsButtonProps) => (
  <PopoverRoot>
    <PopoverTrigger asChild>
      <Button size="sm" variant="outline" aria-label="Choose result fields">
        <SlidersHorizontal size={16} />
        Fields
      </Button>
    </PopoverTrigger>
    <PopoverContent width="200px">
      <PopoverArrow />
      <PopoverBody>
        {(Object.keys(FIELD_LABELS) as ResultField[]).map((field) => (
          <FieldToggle key={field} field={field} checked={fields[field]} onToggle={onToggle} />
        ))}
      </PopoverBody>
    </PopoverContent>
  </PopoverRoot>
);

export type GroupRowsButtonProps = {
  /** Metadata keys this comparison can group on. Empty hides the control. */
  availableKeys: string[];
  /** The key currently applied, or `null` when the table is flat. */
  value: string | null;
  onChange: (key: string | null) => void;
};

const NO_GROUPING = "__none__";

const GROUPABLE_FIELD_HELP =
  "Only fields that split these rows. A field with one value everywhere, " +
  "or a different value on every row, is left out.";

/**
 * Group the comparison rows by a dataset-entry metadata key.
 */
export const GroupRowsButton = ({ availableKeys, value, onChange }: GroupRowsButtonProps) => {
  if (availableKeys.length === 0) return null;
  return (
    <PopoverRoot>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-label="Group rows by a metadata field"
          data-testid="group-by-row-button"
          // Pinned so picking a field does not resize the button and shove
          // every control to its right along the toolbar. Long keys truncate
          // instead of growing; the full name is in the menu either way.
          minWidth="150px"
          maxWidth="150px"
          justifyContent="flex-start"
        >
          <ListTree size={16} style={{ flexShrink: 0 }} />
          {/* The applied key, not "Group rows by: No grouping" — the idle
              state should read as an invitation, not as a stated negative. */}
          <Text truncate>{value ? `Grouped by ${value}` : "Group rows"}</Text>
        </Button>
      </PopoverTrigger>
      <PopoverContent width="240px" data-testid="group-by-row-dropdown">
        <PopoverArrow />
        <PopoverBody>
          <HStack gap={1.5} align="center" marginBottom={2}>
            <Text textStyle="xs" color="fg.muted" fontWeight="medium">
              Fields
            </Text>
            {/* Why a field is missing is the question this control provokes,
                and the answer is not guessable from the list itself. */}
            <Tooltip content={GROUPABLE_FIELD_HELP}>
              <Box color="fg.muted" display="flex" cursor="pointer">
                <HelpCircle size={12} />
              </Box>
            </Tooltip>
          </HStack>
          <RadioGroup
            value={value ?? NO_GROUPING}
            onValueChange={(d: { value: string | null }) => {
              if (d.value) onChange(d.value === NO_GROUPING ? null : d.value);
            }}
            size="sm"
          >
            <VStack align="stretch" gap={1.5}>
              <Radio value={NO_GROUPING} data-testid="group-by-row-option-none">
                <Text fontSize="sm">No grouping</Text>
              </Radio>
              {availableKeys.map((key) => (
                <Radio key={key} value={key} data-testid={`group-by-row-option-${key}`}>
                  <Text fontSize="sm">{key}</Text>
                </Radio>
              ))}
            </VStack>
          </RadioGroup>
        </PopoverBody>
      </PopoverContent>
    </PopoverRoot>
  );
};

/**
 * Row height control — how much of each cell's content shows before it needs expanding.
 * Unlike field visibility, nothing is hidden here, only resized, so it's safe (and
 * useful) to persist across sessions — see {@link useResultDisplayPreferences}.
 */
export type RowHeightButtonProps = {
  value: RowHeight;
  onChange: (value: RowHeight) => void;
};

export const RowHeightButton = ({ value, onChange }: RowHeightButtonProps) => (
  <PopoverRoot>
    <PopoverTrigger asChild>
      <Button size="sm" variant="outline" aria-label="Change row height">
        <Rows3 size={16} />
        Row height
      </Button>
    </PopoverTrigger>
    <PopoverContent width="160px">
      <PopoverArrow />
      <PopoverBody>
        <RadioGroup
          value={value}
          onValueChange={(d: { value: string | null }) => {
            if (d.value) onChange(d.value as RowHeight);
          }}
          size="sm"
        >
          <VStack align="stretch" gap={1.5}>
            {ROW_HEIGHT_OPTIONS.map((option) => (
              <Radio key={option.value} value={option.value}>
                <Text fontSize="sm">{option.label}</Text>
              </Radio>
            ))}
          </VStack>
        </RadioGroup>
      </PopoverBody>
    </PopoverContent>
  </PopoverRoot>
);

/**
 * Main table component that chooses between single run and comparison modes
 */
export function BatchEvaluationResultsTable({
  data,
  isLoading,
  hiddenColumns = new Set(),
  comparisonData,
  targetColors = {},
  showOutputs = true,
  showEvaluations = true,
  showCostAndLatency = true,
  rowHeight = DEFAULT_ROW_HEIGHT,
  disableVirtualization = false,
  groupBy,
  describeFailure,
  renderEvaluatorResult,
  renderTracePeek,
  renderFeedback,
  onOpenTrace,
  renderDatasetImage,
  rowView,
  focusRow,
  onFocusRowHandled,
}: BatchEvaluationResultsTableProps) {
  // Determine if we're in comparison mode
  if (comparisonData && comparedRunsOf(comparisonData)) {
    return (
      <ComparisonTable
        comparisonData={comparisonData}
        isLoading={isLoading}
        hiddenColumns={hiddenColumns}
        showOutputs={showOutputs}
        showEvaluations={showEvaluations}
        showCostAndLatency={showCostAndLatency}
        rowHeight={rowHeight}
        disableVirtualization={disableVirtualization}
        groupBy={groupBy}
        describeFailure={describeFailure}
        renderEvaluatorResult={renderEvaluatorResult}
        renderTracePeek={renderTracePeek}
        onOpenTrace={onOpenTrace}
        rowView={rowView}
      />
    );
  }

  return (
    <SingleRunTable
      data={data}
      isLoading={isLoading}
      hiddenColumns={hiddenColumns}
      targetColors={targetColors}
      showOutputs={showOutputs}
      showEvaluations={showEvaluations}
      showCostAndLatency={showCostAndLatency}
      rowHeight={rowHeight}
      disableVirtualization={disableVirtualization}
      describeFailure={describeFailure}
      renderEvaluatorResult={renderEvaluatorResult}
      renderTracePeek={renderTracePeek}
      renderFeedback={renderFeedback}
      onOpenTrace={onOpenTrace}
      rowView={rowView}
      renderDatasetImage={renderDatasetImage}
      focusRow={focusRow}
      onFocusRowHandled={onFocusRowHandled}
    />
  );
}

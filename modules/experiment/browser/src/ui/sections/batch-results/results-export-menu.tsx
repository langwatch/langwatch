/**
 * The results page's Export menu: a CSV download, the rows added to an existing dataset, or a new
 * dataset made from them. Every action takes the rows the table's filters keep, in its order.
 */
import { Menu } from "@langwatch/design-system/menu";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Text } from "@langwatch/design-system/primitives";
import { ChevronDown, Database, DatabaseZap, Download } from "lucide-react";
import { useState } from "react";

import { useFeedbackForExport } from "../../../behavior/batch-evaluation-results/use-feedback-for-export.ts";
import {
  type PickedDataset,
  useResultsDatasetExport,
} from "../../../behavior/batch-evaluation-results/use-results-dataset-export.ts";
import { useResultFeedbackHandle } from "../../../behavior/result-feedback-context.ts";
import {
  type ResultDatasetExport,
  resultsAsDataset,
} from "../../../model/batch-evaluation-results.dataset-export.ts";
import {
  comparedRunsOf,
  groupedComparisonPositions,
  viewComparisonPositions,
  viewRunRows,
} from "../../../model/batch-evaluation-results.row-selection.ts";
import {
  EMPTY_ROW_VIEW,
  isViewActive,
  type ResultRowView,
} from "../../../model/batch-evaluation-results.row-view.ts";
import type { FeedbackIndex } from "../../../model/result-feedback.ts";
import { downloadCsv } from "../batch-evaluation-results.csv.ts";
import {
  type BatchEvaluationData,
  type BatchResultRow,
  type ComparisonRunData,
  rowsInRun,
} from "../batch-evaluation-results.types.ts";
import { useResultsGrouping } from "../use-results-grouping.ts";
import { AddResultsToDatasetDialog } from "./add-results-to-dataset-dialog.tsx";

type ResultsExportMenuProps = {
  data: BatchEvaluationData | null;
  experimentName: string;
  projectId: string | undefined;
  /** The table's sort and filters; the export takes the same rows. */
  view?: ResultRowView;
  /** The compared runs while comparing; the export then takes the rows the comparison keeps. */
  comparisonData?: ComparisonRunData[] | null;
  /** The dataset column a comparison groups its rows by, if any. */
  groupBy?: string | null;
};

const rowsText = (count: number) => `${count} ${count === 1 ? "row" : "rows"}`;

/**
 * The run's rows as the table shows them: filtered and sorted, ratings included. While comparing,
 * the run's rows at the positions the comparison keeps, in its order, grouped as it groups.
 */
export const exportedRowsOf = ({
  data,
  view,
  feedback,
  comparisonData,
  groupBy,
}: {
  data: BatchEvaluationData;
  view: ResultRowView;
  feedback: FeedbackIndex | undefined;
  comparisonData: readonly ComparisonRunData[] | null | undefined;
  groupBy: string | null;
}): BatchResultRow[] => {
  const compared = comparedRunsOf(comparisonData);
  if (!compared) return viewRunRows({ rows: rowsInRun(data.rows), view, feedback });
  const runs = compared.map((run) => run.data?.rows ?? null);
  const positions = viewComparisonPositions({ runs, view });
  return groupedComparisonPositions({ runs, positions, groupBy })
    .map((position) => data.rows[position])
    .filter((row): row is BatchResultRow => row !== undefined && !row.notInRun);
};

export const ResultsExportMenu = ({
  data,
  experimentName,
  projectId,
  view = EMPTY_ROW_VIEW,
  comparisonData,
  groupBy = null,
}: ResultsExportMenuProps) => {
  const feedback = useResultFeedbackHandle()?.index;
  const datasetExport = useResultsDatasetExport({ projectId });
  const readFeedback = useFeedbackForExport({ projectId });
  // The rows are taken when the dataset is picked, so a run still writing rows cannot change them.
  const [picked, setPicked] = useState<{
    dataset: PickedDataset;
    exported: ResultDatasetExport;
  } | null>(null);
  const { availableKeys } = useResultsGrouping({
    source: "dataset-entry",
    comparisonData: comparisonData ?? null,
  });
  const effectiveGroupBy = groupBy && availableKeys.includes(groupBy) ? groupBy : null;
  const rows = data
    ? exportedRowsOf({ data, view, feedback, comparisonData, groupBy: effectiveGroupBy })
    : [];
  const filtered = isViewActive(view) && !!data && rows.length !== rowsInRun(data.rows).length;
  const exportedData = data ? { ...data, rows } : null;
  const asDataset = () =>
    resultsAsDataset({
      datasetColumns: exportedData?.datasetColumns ?? [],
      targetColumns: exportedData?.targetColumns ?? [],
      evaluatorNames: exportedData?.evaluatorNames ?? {},
      rows,
    });

  return (
    <>
      <Menu.Root>
        <Menu.Trigger asChild>
          <PageLayout.HeaderButton disabled={rows.length === 0} data-testid="results-export-menu">
            <Download size={16} /> Export
            <ChevronDown size={14} />
          </PageLayout.HeaderButton>
        </Menu.Trigger>
        <Menu.Content minWidth="260px">
          {filtered && (
            <Text textStyle="xs" color="fg.muted" paddingX={2} paddingY={1.5}>
              {`Exports the ${rowsText(rows.length)} your filters keep`}
            </Text>
          )}
          <Menu.Item
            value="csv"
            onClick={async () => {
              if (!data || !exportedData) return;
              const { experimentId, runId } = exportedData;
              const read = await readFeedback({ experimentId, runId });
              // Rows and rating columns follow one complete read; a partial one uses the table.
              const fresh = read && !read.isTruncated ? read.index : undefined;
              const csvRows = fresh
                ? exportedRowsOf({
                    data,
                    view,
                    feedback: fresh,
                    comparisonData,
                    groupBy: effectiveGroupBy,
                  })
                : rows;
              downloadCsv({ ...exportedData, rows: csvRows }, experimentName, { feedback: fresh });
            }}
            data-testid="results-export-csv"
          >
            <Download size={14} />
            {`Download CSV (${rowsText(rows.length)})`}
          </Menu.Item>
          <Menu.Item
            value="add-to-dataset"
            onClick={() =>
              datasetExport.pickDataset((dataset) => setPicked({ dataset, exported: asDataset() }))
            }
            data-testid="results-export-add-to-dataset"
          >
            <Database size={14} />
            {`Add ${rowsText(rows.length)} to a dataset`}
          </Menu.Item>
          <Menu.Item
            value="create-dataset"
            onClick={() =>
              datasetExport.createDataset({
                name: `${experimentName} results`,
                exported: asDataset(),
              })
            }
            data-testid="results-export-create-dataset"
          >
            <DatabaseZap size={14} />
            {`Create a dataset from ${rowsText(rows.length)}`}
          </Menu.Item>
        </Menu.Content>
      </Menu.Root>
      {picked && (
        <AddResultsToDatasetDialog
          dataset={picked.dataset}
          exported={picked.exported}
          onAdd={datasetExport.addRecords}
          onClose={() => setPicked(null)}
        />
      )}
    </>
  );
};

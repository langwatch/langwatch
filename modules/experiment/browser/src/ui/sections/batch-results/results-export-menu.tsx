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
import { resultsAsDataset } from "../../../model/batch-evaluation-results.dataset-export.ts";
import {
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
import { AddResultsToDatasetDialog } from "./add-results-to-dataset-dialog.tsx";

type ResultsExportMenuProps = {
  data: BatchEvaluationData | null;
  experimentName: string;
  projectId: string | undefined;
  /** The table's sort and filters; the export takes the same rows. */
  view?: ResultRowView;
  /** The compared runs while comparing; the export then takes the rows the comparison keeps. */
  comparisonData?: ComparisonRunData[] | null;
};

const rowsText = (count: number) => `${count} ${count === 1 ? "row" : "rows"}`;

/**
 * The run's rows as the table shows them: filtered and sorted, ratings included. While comparing,
 * the run's rows at the positions the comparison keeps, in its order.
 */
export const exportedRowsOf = ({
  data,
  view,
  feedback,
  comparisonData,
}: {
  data: BatchEvaluationData;
  view: ResultRowView;
  feedback: FeedbackIndex | undefined;
  comparisonData: ComparisonRunData[] | null | undefined;
}): BatchResultRow[] => {
  if (!comparisonData) return viewRunRows({ rows: rowsInRun(data.rows), view, feedback });
  const runs = comparisonData.map((run) => run.data?.rows ?? null);
  return viewComparisonPositions({ runs, view })
    .map((position) => data.rows[position])
    .filter((row): row is BatchResultRow => row !== undefined && !row.notInRun);
};

export const ResultsExportMenu = ({
  data,
  experimentName,
  projectId,
  view = EMPTY_ROW_VIEW,
  comparisonData,
}: ResultsExportMenuProps) => {
  const feedback = useResultFeedbackHandle()?.index;
  const datasetExport = useResultsDatasetExport({ projectId });
  const readFeedback = useFeedbackForExport({ projectId });
  const [picked, setPicked] = useState<PickedDataset | null>(null);
  const rows = data ? exportedRowsOf({ data, view, feedback, comparisonData }) : [];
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
              if (!exportedData) return;
              const { experimentId, runId } = exportedData;
              const feedback = await readFeedback({ experimentId, runId });
              downloadCsv(exportedData, experimentName, { feedback });
            }}
            data-testid="results-export-csv"
          >
            <Download size={14} />
            {`Download CSV (${rowsText(rows.length)})`}
          </Menu.Item>
          <Menu.Item
            value="add-to-dataset"
            onClick={() => datasetExport.pickDataset(setPicked)}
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
          dataset={picked}
          exported={asDataset()}
          onAdd={datasetExport.addRecords}
          onClose={() => setPicked(null)}
        />
      )}
    </>
  );
};

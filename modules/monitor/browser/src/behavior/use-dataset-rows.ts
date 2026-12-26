import { datasetClient } from "@langwatch/dataset-client";

import { expectedColumnOf, type JudgeTestRow, rowsOfRecords } from "../model/judge-test-rows.ts";
import { type BacktestColumns, columnsForDataset } from "../model/online-evaluation-backtest.ts";
import type { BacktestDataset } from "./use-online-evaluation-backtest.ts";
import type { RowsStatus } from "./use-query-rows.ts";

/** The columns picked by hand; one not picked is matched by its name. */
export type DatasetPicks = Readonly<{ columns: BacktestColumns; expected?: string | undefined }>;

/** A dataset's first rows as Test it runs them, each variable read from its column. */
export function useDatasetRows({
  projectId,
  dataset,
  variables,
  picks,
  limit,
}: {
  projectId: string;
  dataset: BacktestDataset;
  variables: readonly string[];
  picks: DatasetPicks;
  limit: number;
}) {
  const page = datasetClient.datasetRecord.listPaginated.useQuery(
    { projectId, datasetId: dataset.id, page: 1, limit },
    { retry: false },
  );
  const columns = columnsForDataset({
    variables,
    columns: dataset.columns,
    picked: picks.columns,
  });
  const expectedColumn = expectedColumnOf({
    columns: dataset.columns,
    picked: picks.expected,
    used: Object.values(columns),
  });
  const rows: readonly JudgeTestRow[] = rowsOfRecords({
    records: page.data?.datasetRecords ?? [],
    columns,
    expectedColumn,
  });
  const unread: RowsStatus = page.isError ? "failed" : "loading";
  const status: RowsStatus = page.data === undefined ? unread : "ready";
  return {
    rows,
    columns,
    expectedColumn,
    /** How many rows the dataset has, once read. */
    total: page.data?.count,
    status,
    retry: () => void page.refetch(),
  };
}

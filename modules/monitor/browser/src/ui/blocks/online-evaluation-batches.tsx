/**
 * The Results tab's Batches section for a batch-level evaluation: each closed window, newest
 * first, with how many of its matched items were judged.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { Badge, Text } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationBatch } from "@langwatch/evaluation-contract";

import {
  batchItemsHeaderOf,
  batchStatusOf,
  batchWindowOf,
} from "../../model/online-evaluation-batch-words.ts";

export function OnlineEvaluationBatchList({
  batches,
  query,
  timeZone,
  emptyText,
}: {
  /** Newest window first, as the server sends them. */
  batches: readonly OnlineEvaluationBatch[];
  /** The statement whose items the windows count. */
  query: string | null | undefined;
  timeZone: string;
  /** What shows before the first window. */
  emptyText: string;
}) {
  if (batches.length === 0) {
    return (
      <Card title="Batches" data-testid="results-batches">
        <Text textStyle="sm" color="fg.muted" data-testid="results-batches-empty">
          {emptyText}
        </Text>
      </Card>
    );
  }
  return (
    <Card title="Batches" padding="none" data-testid="results-batches">
      <ListTable headerCase="sentence">
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="34%">Window</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="14%">Status</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="52%">
              {batchItemsHeaderOf({ query, batches })}
            </ListTable.ColumnHeader>
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {batches.map((batch) => {
            const status = batchStatusOf({ batch });
            return (
              <ListTable.Row key={batch.periodEnd} data-testid={`results-batch-${batch.periodEnd}`}>
                <ListTable.Cell>
                  <Text textStyle="sm" fontVariantNumeric="tabular-nums">
                    {batchWindowOf({ batch, timeZone })}
                  </Text>
                </ListTable.Cell>
                <ListTable.Cell>
                  <Badge colorPalette={status.tone} variant="subtle">
                    {status.badge}
                  </Badge>
                </ListTable.Cell>
                <ListTable.Cell>
                  <Text
                    textStyle="sm"
                    fontVariantNumeric="tabular-nums"
                    color={status.tone === "red" ? "fg.error" : undefined}
                    data-testid="results-batch-line"
                  >
                    {status.line}
                  </Text>
                </ListTable.Cell>
              </ListTable.Row>
            );
          })}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}

/**
 * The Results tab's Batches section for a batch-level evaluation: each closed window, newest
 * first, with how many of its matched items were judged.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { Badge, Text, VStack } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationBatch } from "@langwatch/evaluation-contract";

import { batchStatusOf, batchWindowOf } from "../../model/online-evaluation-batch-words.ts";

export function OnlineEvaluationBatchList({
  batches,
  items,
  timeZone,
  emptyText,
}: {
  /** Newest window first, as the server sends them. */
  batches: readonly OnlineEvaluationBatch[];
  /** What one batch judges, as a plural noun ("traces"). */
  items: string;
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
      <ListTable>
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="34%">Window</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="14%">Status</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="52%">Judged</ListTable.ColumnHeader>
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {batches.map((batch) => {
            const status = batchStatusOf({ batch, items });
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
                  <VStack align="start" gap={0.5}>
                    <Text textStyle="sm" fontVariantNumeric="tabular-nums">
                      {status.line}
                    </Text>
                    {status.error && (
                      <Text textStyle="xs" color="fg.error" data-testid="results-batch-error">
                        {status.error}
                      </Text>
                    )}
                  </VStack>
                </ListTable.Cell>
              </ListTable.Row>
            );
          })}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}

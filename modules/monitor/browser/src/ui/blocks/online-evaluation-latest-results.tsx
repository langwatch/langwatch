/**
 * An evaluation's latest results on its Results tab: each titled by its trace's name and duration,
 * when it ran beside the title, the details under it and its verdict, each opening its trace.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { Badge, HStack, Text } from "@langwatch/design-system/primitives";

import type { LatestResultRow } from "../../model/online-evaluation-latest-results.ts";

export function OnlineEvaluationLatestResults({
  rows,
  onOpenTrace,
}: {
  rows: readonly LatestResultRow[];
  onOpenTrace: (traceId: string) => void;
}) {
  if (rows.length === 0) {
    return (
      <Card title="Latest results" padding="lg" data-testid="results-latest">
        <Text textStyle="sm" color="fg.muted" data-testid="results-latest-empty">
          Nothing was judged in this window.
        </Text>
      </Card>
    );
  }
  return (
    <Card padding="none" data-testid="results-latest">
      <ListTable headerCase="sentence" tableLayout="fixed">
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader>Latest results</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="140px">Result</ListTable.ColumnHeader>
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {rows.map((row) => (
            <ListTable.Row
              key={row.id}
              onActivate={() => onOpenTrace(row.traceId)}
              data-testid="results-latest-row"
            >
              <ListTable.Cell>
                <HStack gap="2" justify="space-between" minWidth="0" title={row.when}>
                  <Text
                    textStyle="bodySm"
                    fontWeight="medium"
                    truncate
                    minWidth="0"
                    data-testid="results-latest-title"
                  >
                    <ListTable.RowAction onActivate={() => onOpenTrace(row.traceId)}>
                      {row.title}
                    </ListTable.RowAction>
                  </Text>
                  {row.title !== row.when && (
                    <Text
                      textStyle="xs"
                      color="fg.muted"
                      flexShrink={0}
                      data-testid="results-latest-when"
                    >
                      {row.when}
                    </Text>
                  )}
                </HStack>
                {row.detail && (
                  <Text
                    textStyle="sm"
                    color="fg.muted"
                    truncate
                    title={row.detail}
                    data-testid="results-latest-detail"
                  >
                    {row.detail}
                  </Text>
                )}
              </ListTable.Cell>
              <ListTable.Cell width="140px">
                <Badge
                  colorPalette={row.verdict.palette}
                  variant="subtle"
                  size="sm"
                  maxWidth="full"
                  truncate
                  title={row.verdict.text}
                  data-palette={row.verdict.palette}
                  data-testid="results-latest-verdict"
                >
                  {row.verdict.text}
                </Badge>
              </ListTable.Cell>
            </ListTable.Row>
          ))}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}

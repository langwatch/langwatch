import { InlineCode } from "@langwatch/design-system/inline-code";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Button, Text } from "@langwatch/design-system/primitives";
import { FileCheck, RotateCcw } from "lucide-react";

import {
  describeErased,
  describeSubject,
  type ErasureRow,
  requesterName,
} from "../../model/erasure-request-format.ts";
import { formatDay, formatDayTime } from "../../model/removal-copy.ts";
import { ErasureStatusChip } from "../elements/erasure-status-chip.tsx";

/** Every GDPR erasure request in the organization, newest first. */
export function ErasureRequestsTable({
  rows,
  onOpenRecord,
  onRetryRequest,
  retryingRequestId,
}: {
  rows: ErasureRow[];
  onOpenRecord: (requestId: string) => void;
  onRetryRequest: (requestId: string) => void;
  retryingRequestId: string | undefined;
}) {
  if (rows.length === 0) {
    return <NoDataInfoBlock size="line" title="No erasure requests yet." />;
  }
  return (
    <ListTable scroll="x" scrollLabel="Erasure requests">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Requested</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>By</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>What</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Reference</ListTable.ColumnHeader>
          <ListTable.ColumnHeader align="end">Traces</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Status</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Finished</ListTable.ColumnHeader>
          <ListTable.ActionHeader />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {rows.map((row) => (
          <ListTable.Row key={row.id} data-testid="erasure-request-row">
            <ListTable.Cell tone="muted" nowrap>
              {formatDay({ at: row.requestedAt })}
            </ListTable.Cell>
            <ListTable.Cell>{requesterName({ row })}</ListTable.Cell>
            <ListTable.Cell>
              {row.subject.kind === "user_id" ? (
                <Text>
                  User ID <InlineCode>{row.subject.userId ?? ""}</InlineCode>
                </Text>
              ) : (
                describeSubject({ row })
              )}
            </ListTable.Cell>
            <ListTable.Cell tone="muted">{row.reference ?? "-"}</ListTable.Cell>
            <ListTable.Cell numeric>{describeErased({ row })}</ListTable.Cell>
            <ListTable.Cell>
              <ErasureStatusChip status={row.status} progressPercent={row.progressPercent} />
            </ListTable.Cell>
            <ListTable.Cell tone="muted" nowrap>
              {row.finishedAt !== null ? formatDayTime({ at: row.finishedAt }) : "-"}
            </ListTable.Cell>
            <ListTable.ActionCell>
              {row.status === "failed" && (
                <Button
                  size="xs"
                  variant="ghost"
                  loading={retryingRequestId === row.id}
                  onClick={() => onRetryRequest(row.id)}
                >
                  <RotateCcw size={14} />
                  Retry
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={() => onOpenRecord(row.id)}>
                <FileCheck size={14} />
                Record
              </Button>
            </ListTable.ActionCell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

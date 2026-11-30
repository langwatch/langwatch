/** The operator's own requests waiting for their passkey, each linking to its approval page. */

import { Link } from "@langwatch/browser-host/link";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { ListTable } from "@langwatch/design-system/list-table";
import { Button, Text } from "@langwatch/design-system/primitives";
import type { StaffAccessSessionView } from "@langwatch/staff-access-contract";

import { ScopeBadges } from "../elements/scope-list.tsx";

export function AwaitingApprovalList({
  requests,
}: {
  requests: readonly StaffAccessSessionView[];
}) {
  return (
    <ListTable density="compact" scroll="x" scrollLabel="Requests waiting for your approval">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Access</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Names</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Reason</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Expires</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="fit" label="Actions" />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {requests.map((request) => (
          <ListTable.Row key={request.requestId} data-testid="staff-access-awaiting-row">
            <ListTable.Cell>
              <ScopeBadges scopes={request.scopes} />
            </ListTable.Cell>
            <ListTable.Cell>
              <Text truncate>
                {request.subjects.length > 0
                  ? request.subjects.map((subject) => subject.email ?? subject.userId).join(", ")
                  : (request.organizationName ?? "All organizations")}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>
              <Text textStyle="bodySm" lineClamp={2} title={request.reason}>
                {request.reason}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>
              <FormattedDate value={request.expiresAt} display="relative" />
            </ListTable.Cell>
            <ListTable.Cell>
              <Button asChild size="sm" colorPalette="accent">
                <Link href={`/ops/agents/approve/${request.requestId}`}>Review</Link>
              </Button>
            </ListTable.Cell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

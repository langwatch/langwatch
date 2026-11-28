/** Recent suspensions, newest first: who, why, what changed, and a lift for each open one. */

import type { AccountSuspensionView } from "@langwatch/account-suspension-contract";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Badge, Button, Text } from "@langwatch/design-system/primitives";
import { UserCheck } from "lucide-react";

import { actorLine, changedLine, STATUS_LABEL, STEP_LABEL } from "../../model/suspension-copy.ts";

const STATUS_PALETTE = { active: "red", suspending: "orange", lifted: "gray" } as const;

export function SuspensionsTable({
  suspensions,
  onLift,
}: {
  suspensions: readonly AccountSuspensionView[];
  onLift: (suspension: AccountSuspensionView) => void;
}) {
  return (
    <ListTable density="compact" scroll="x" scrollLabel="Account suspensions">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Account</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Reason</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Switched off</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Run by</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Since</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Status</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="fit" label="Actions" />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {suspensions.length === 0 ? (
          <ListTable.SpanRow columns={7}>
            <NoDataInfoBlock
              icon={<UserCheck />}
              title="No suspensions."
              description="Accounts suspended from here or by an approved agent show here."
            />
          </ListTable.SpanRow>
        ) : null}
        {suspensions.map((suspension) => (
          <ListTable.Row key={suspension.id} data-testid="suspension-row">
            <ListTable.Cell>
              <Text truncate>{suspension.userEmail ?? suspension.userId}</Text>
              <Text textStyle="xs" color="fg.muted" truncate>
                {suspension.userId}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>
              <Text textStyle="bodySm" lineClamp={2} title={suspension.reason}>
                {suspension.reason}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>
              <Text textStyle="bodySm">{changedLine(suspension.counts)}</Text>
              {suspension.needsHuman.length > 0 && (
                <Text textStyle="xs" color="fg.warning" data-testid="suspension-needs-human">
                  {`Needs a human: ${suspension.needsHuman.map((org) => org.organizationName).join(", ")}`}
                </Text>
              )}
              {suspension.failedSteps.length > 0 && (
                <Text textStyle="xs" color="fg.error" data-testid="suspension-failed-steps">
                  {`Not finished: ${suspension.failedSteps.map((step) => STEP_LABEL[step]).join(", ")}`}
                </Text>
              )}
            </ListTable.Cell>
            <ListTable.Cell>
              <Text textStyle="bodySm" truncate>
                {actorLine(suspension)}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>
              <FormattedDate value={suspension.suspendedAt} display="relative" />
            </ListTable.Cell>
            <ListTable.Cell>
              <Badge size="sm" variant="subtle" colorPalette={STATUS_PALETTE[suspension.status]}>
                {STATUS_LABEL[suspension.status]}
              </Badge>
            </ListTable.Cell>
            <ListTable.Cell>
              {suspension.liftedAt === null ? (
                <Button size="sm" variant="outline" onClick={() => onLift(suspension)}>
                  Lift
                </Button>
              ) : null}
            </ListTable.Cell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

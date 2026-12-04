import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Button, Text } from "@langwatch/design-system/primitives";
import type { BannedEmailDomain } from "@langwatch/organization-contract";
import { ShieldBan } from "lucide-react";

import { formatDateTime } from "../../../admin/ui/elements/admin-cells.tsx";
import { VIA_LABEL } from "../../model/banned-email-domain-copy.ts";

/** Every banned domain with its reason, who banned it, when and how, and an Unban per row. */
export function BannedDomainsTable({
  rows,
  onUnban,
}: {
  rows: readonly BannedEmailDomain[];
  onUnban: (domain: string) => void;
}) {
  return (
    <ListTable density="compact" scroll="x" scrollLabel="Banned email domains">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Domain</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Reason</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Banned by</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>When</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Via</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="fit" label="Actions" />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {rows.length === 0 ? (
          <ListTable.SpanRow columns={6}>
            <NoDataInfoBlock
              icon={<ShieldBan />}
              title="No domain is banned."
              description="Ban a domain above to refuse new sign-ups from it and its subdomains."
            />
          </ListTable.SpanRow>
        ) : null}
        {rows.map((row) => (
          <ListTable.Row key={row.domain} data-testid="banned-email-domain-row">
            <ListTable.Cell>
              <Text fontFamily="mono" whiteSpace="nowrap">
                {row.domain}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>{row.reason ?? "—"}</ListTable.Cell>
            <ListTable.Cell>{row.bannedBy.email ?? row.bannedBy.userId}</ListTable.Cell>
            <ListTable.Cell>{formatDateTime(row.createdAt)}</ListTable.Cell>
            <ListTable.Cell>{VIA_LABEL[row.via]}</ListTable.Cell>
            <ListTable.Cell>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Unban ${row.domain}`}
                onClick={() => onUnban(row.domain)}
              >
                Unban
              </Button>
            </ListTable.Cell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

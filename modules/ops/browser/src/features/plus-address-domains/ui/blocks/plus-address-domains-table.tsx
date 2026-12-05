import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Button, Text } from "@langwatch/design-system/primitives";
import type { PlusAddressDomain } from "@langwatch/organization-contract";
import { AtSign } from "lucide-react";

import { formatDateTime } from "../../../admin/ui/elements/admin-cells.tsx";
import {
  PLUS_ADDRESS_DOMAINS_EMPTY,
  PLUS_ADDRESS_DOMAINS_HEADING,
  PLUS_ADDRESS_VIA_LABEL,
} from "../../model/plus-address-domain-copy.ts";

/** Every allowed domain with its reason, who allowed it, when and how, and a Remove per row. */
export function PlusAddressDomainsTable({
  rows,
  onRemove,
}: {
  rows: readonly PlusAddressDomain[];
  onRemove: (domain: string) => void;
}) {
  return (
    <ListTable density="compact" scroll="x" scrollLabel={PLUS_ADDRESS_DOMAINS_HEADING}>
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Domain</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Reason</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Allowed by</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>When</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Via</ListTable.ColumnHeader>
          <ListTable.ColumnHeader width="fit" label="Actions" />
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {rows.length === 0 ? (
          <ListTable.SpanRow columns={6}>
            <NoDataInfoBlock
              icon={<AtSign />}
              title={PLUS_ADDRESS_DOMAINS_EMPTY}
              description="Allow a domain above to let new accounts on it, and its subdomains, sign up with a plus address."
            />
          </ListTable.SpanRow>
        ) : null}
        {rows.map((row) => (
          <ListTable.Row key={row.domain} data-testid="plus-address-domain-row">
            <ListTable.Cell>
              <Text fontFamily="mono" whiteSpace="nowrap">
                {row.domain}
              </Text>
            </ListTable.Cell>
            <ListTable.Cell>{row.reason ?? "—"}</ListTable.Cell>
            <ListTable.Cell>
              {row.allowedBy ? (row.allowedBy.email ?? row.allowedBy.userId) : "—"}
            </ListTable.Cell>
            <ListTable.Cell>{formatDateTime(row.createdAt)}</ListTable.Cell>
            <ListTable.Cell>{PLUS_ADDRESS_VIA_LABEL[row.via]}</ListTable.Cell>
            <ListTable.Cell>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Remove ${row.domain}`}
                onClick={() => onRemove(row.domain)}
              >
                Remove
              </Button>
            </ListTable.Cell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

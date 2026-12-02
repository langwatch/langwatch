import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Box, Button, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { HandledErrorAlert } from "@langwatch/error-views";
import { ShieldBan } from "lucide-react";
import { useState } from "react";

import { formatDateTime } from "../../../admin/ui/elements/admin-cells.tsx";
import { useBannedEmailDomains } from "../../behavior/use-banned-email-domains.ts";
import {
  BANNED_EMAIL_DOMAINS_FLOOR,
  BANNED_EMAIL_DOMAINS_INTRO,
  UNBAN_CONSEQUENCE,
  VIA_LABEL,
} from "../../model/banned-email-domain-copy.ts";

/**
 * Which email domains may not sign up (ADR-210): ban with an optional reason, list, unban after a
 * confirmation. A refused ban shows its reason under the form and keeps what was typed.
 */
export function BannedEmailDomainsContent() {
  const [domain, setDomain] = useState("");
  const [reason, setReason] = useState("");
  const [unbanning, setUnbanning] = useState<string | null>(null);
  const { list, ban, unban } = useBannedEmailDomains({
    onBanned: () => {
      setDomain("");
      setReason("");
    },
  });

  if (list.isLoading) return <SkeletonRows rows={4} />;
  if (list.error) {
    return (
      <HandledErrorAlert error={list.error} fallbackTitle="Couldn't load the banned domains" />
    );
  }

  const rows = list.data ?? [];
  return (
    <VStack align="stretch" gap={6}>
      <Text color="fg.muted">{BANNED_EMAIL_DOMAINS_INTRO}</Text>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!domain.trim()) return;
          ban.mutate({
            domain: domain.trim(),
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          });
        }}
      >
        <VStack align="stretch" gap={3}>
          <HStack gap={3} wrap="wrap">
            <Input
              size="sm"
              aria-label="Domain to ban"
              placeholder="example-spam.com"
              value={domain}
              required
              onChange={(event) => setDomain(event.target.value)}
              maxWidth="280px"
            />
            <Input
              size="sm"
              aria-label="Reason (optional)"
              placeholder="Reason (optional)"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
              maxWidth="360px"
            />
            <Button type="submit" colorPalette="accent" size="sm" loading={ban.isPending}>
              Ban domain
            </Button>
          </HStack>
          {ban.error ? (
            <Box data-testid="banned-email-domains-refusal">
              <HandledErrorAlert error={ban.error} />
            </Box>
          ) : null}
        </VStack>
      </form>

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
                <Text fontFamily="mono">{row.domain}</Text>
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
                  onClick={() => setUnbanning(row.domain)}
                >
                  Unban
                </Button>
              </ListTable.Cell>
            </ListTable.Row>
          ))}
        </ListTable.Body>
      </ListTable>

      <Text textStyle="bodySm" color="fg.muted" data-testid="banned-email-domains-floor">
        {BANNED_EMAIL_DOMAINS_FLOOR}
      </Text>

      <ConfirmDialog
        open={unbanning !== null}
        onClose={() => setUnbanning(null)}
        onConfirm={() => {
          if (unbanning) unban.mutate({ domain: unbanning });
          setUnbanning(null);
        }}
        title={`Unban ${unbanning ?? "this domain"}?`}
        description={UNBAN_CONSEQUENCE}
        confirmLabel="Unban"
        loading={unban.isPending}
      />
    </VStack>
  );
}

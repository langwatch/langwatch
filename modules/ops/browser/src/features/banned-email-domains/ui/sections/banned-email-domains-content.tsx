import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { HandledErrorAlert } from "@langwatch/error-views";
import { useState } from "react";

import { useBannedEmailDomains } from "../../behavior/use-banned-email-domains.ts";
import {
  BANNED_EMAIL_DOMAINS_FLOOR,
  BANNED_EMAIL_DOMAINS_INTRO,
  UNBAN_CONSEQUENCE,
} from "../../model/banned-email-domain-copy.ts";
import { BanDomainForm } from "../blocks/ban-domain-form.tsx";
import { BannedDomainsTable } from "../blocks/banned-domains-table.tsx";

/**
 * Which email domains may not sign up (ADR-210): ban with an optional reason, list, unban after a
 * confirmation that stays open until the unban lands. A failed refresh keeps the rows it holds.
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
    onUnbanned: () => setUnbanning(null),
  });

  if (list.isLoading) return <SkeletonRows rows={4} />;
  const loadError = list.error ? (
    <HandledErrorAlert
      error={list.error}
      fallbackTitle="Couldn't load the banned domains"
      onRetry={() => void list.refetch()}
    />
  ) : null;
  if (!list.data) return loadError;

  return (
    <VStack align="stretch" gap={6}>
      <Text color="fg.muted">{BANNED_EMAIL_DOMAINS_INTRO}</Text>
      <BanDomainForm
        domain={domain}
        reason={reason}
        onDomainChange={(value) => {
          setDomain(value);
          if (ban.error) ban.reset();
        }}
        onReasonChange={(value) => {
          setReason(value);
          if (ban.error) ban.reset();
        }}
        onBan={(input) => ban.mutate(input)}
        pending={ban.isPending}
        error={ban.error}
      />
      {loadError}
      <BannedDomainsTable rows={list.data} onUnban={setUnbanning} />
      <Text textStyle="bodySm" color="fg.muted" data-testid="banned-email-domains-floor">
        {BANNED_EMAIL_DOMAINS_FLOOR}
      </Text>
      <ConfirmDialog
        open={unbanning !== null}
        onClose={() => {
          if (!unban.isPending) setUnbanning(null);
        }}
        onConfirm={() => {
          if (unbanning && !unban.isPending) unban.mutate({ domain: unbanning });
        }}
        title={`Unban ${unbanning ?? "this domain"}?`}
        description={UNBAN_CONSEQUENCE}
        confirmLabel="Unban"
        loading={unban.isPending}
      />
    </VStack>
  );
}

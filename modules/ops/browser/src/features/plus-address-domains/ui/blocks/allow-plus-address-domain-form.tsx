import { Button, HStack, Input, VStack } from "@langwatch/design-system/primitives";
import type { PlusAddressDomainDecision } from "@langwatch/organization-contract";

import { PlusAddressDomainFailure } from "../elements/plus-address-domain-failure.tsx";

/**
 * The domain and optional reason to allow, read-only while the signing runs so a success never
 * clears a later edit. A cancelled passkey or a refusal shows under the form and keeps the text.
 */
export function AllowPlusAddressDomainForm({
  domain,
  reason,
  onDomainChange,
  onReasonChange,
  onAllow,
  pending,
  failure,
}: {
  domain: string;
  reason: string;
  onDomainChange: (value: string) => void;
  onReasonChange: (value: string) => void;
  onAllow: (decision: PlusAddressDomainDecision) => void;
  pending: boolean;
  failure: unknown;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!domain.trim()) return;
        onAllow({
          change: "allow",
          domains: [domain.trim()],
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        });
      }}
    >
      <VStack align="stretch" gap={3}>
        <HStack gap={3} wrap="wrap">
          <Input
            size="sm"
            aria-label="Domain to allow plus addresses on"
            placeholder="your-domain.example"
            value={domain}
            disabled={pending}
            required
            onChange={(event) => onDomainChange(event.target.value)}
            maxWidth="280px"
          />
          <Input
            size="sm"
            aria-label="Reason (optional)"
            placeholder="Reason (optional)"
            value={reason}
            disabled={pending}
            maxLength={500}
            onChange={(event) => onReasonChange(event.target.value)}
            maxWidth="360px"
          />
          <Button type="submit" colorPalette="accent" size="sm" loading={pending}>
            Allow domain
          </Button>
        </HStack>
        {failure ? <PlusAddressDomainFailure failure={failure} /> : null}
      </VStack>
    </form>
  );
}

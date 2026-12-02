import { Box, Button, HStack, Input, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";

/**
 * The domain and optional reason to ban, read-only while the ban runs so a success never clears
 * a later edit. A refusal shows under the form and keeps what was typed.
 */
export function BanDomainForm({
  domain,
  reason,
  onDomainChange,
  onReasonChange,
  onBan,
  pending,
  error,
}: {
  domain: string;
  reason: string;
  onDomainChange: (value: string) => void;
  onReasonChange: (value: string) => void;
  onBan: (input: { domain: string; reason?: string }) => void;
  pending: boolean;
  error: unknown;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!domain.trim()) return;
        onBan({ domain: domain.trim(), ...(reason.trim() ? { reason: reason.trim() } : {}) });
      }}
    >
      <VStack align="stretch" gap={3}>
        <HStack gap={3} wrap="wrap">
          <Input
            size="sm"
            aria-label="Domain to ban"
            placeholder="spam-domain.example"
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
            Ban domain
          </Button>
        </HStack>
        {error ? (
          <Box data-testid="banned-email-domains-refusal">
            <HandledErrorAlert error={error} />
          </Box>
        ) : null}
      </VStack>
    </form>
  );
}

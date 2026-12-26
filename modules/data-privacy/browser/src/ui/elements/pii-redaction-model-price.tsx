import { Button, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Info } from "lucide-react";

import {
  type PiiRedactionModel,
  piiRedactionModelPriceIn,
  piiRedactionModelPriceUnit,
  STRICT_BILLING_NOTE,
  includedFor,
  strictFallbackNote,
  strictFreeNote,
  stoppedUntilOf,
  strictStoppedLabel,
} from "../../model/pii-redaction-level-offer.ts";

/**
 * "$0.50 per 1M characters, pay as you go", or in euros where the organization pays in them, or
 * "Included for your organization" when free ("with your Enterprise licence" self-hosted), with
 * the billing and fallback notes behind an (i). While the monthly limit stopped it, only that.
 */
export function PiiRedactionModelPrice({ model }: { model: PiiRedactionModel }) {
  if (!model.free && model.currency === "unknown") {
    if (model.loading) {
      return (
        <Text fontSize="sm" color="fg.muted" data-testid="pii-redaction-model-price">
          Loading price
        </Text>
      );
    }
    return (
      <HStack gap={1.5} wrap="wrap" align="center" data-testid="pii-redaction-model-price">
        <Text fontSize="sm" fontWeight="600">
          Price not loaded
        </Text>
        <Button size="2xs" variant="ghost" onClick={() => void model.readPrice()}>
          Try again
        </Button>
      </HStack>
    );
  }
  const until = stoppedUntilOf(model);
  if (until) {
    return (
      <Text fontSize="sm" fontWeight="600" data-testid="pii-redaction-model-price">
        {strictStoppedLabel(until)}
      </Text>
    );
  }
  const { free, split } = model;
  const licensed = model.free && model.licensed;
  return (
    <HStack gap={1.5} wrap="wrap" align="center" data-testid="pii-redaction-model-price">
      <Text fontSize="sm" fontWeight="600">
        {model.free ? "Included" : piiRedactionModelPriceIn(model.currency)}
      </Text>
      <Text fontSize="xs" color="fg.muted">
        {model.free ? includedFor({ licensed }) : piiRedactionModelPriceUnit(model.currency)}
      </Text>
      <Tooltip
        contentProps={{ maxWidth: "320px" }}
        content={
          <VStack align="start" gap={1.5}>
            <Text>{free ? strictFreeNote({ licensed }) : STRICT_BILLING_NOTE}</Text>
            <Text>{strictFallbackNote({ split, free })}</Text>
          </VStack>
        }
      >
        <IconButton
          aria-label={licensed ? "What your license includes" : "How Strict is billed"}
          size="2xs"
          variant="ghost"
          color="fg.muted"
        >
          <Info size={13} />
        </IconButton>
      </Tooltip>
    </HStack>
  );
}

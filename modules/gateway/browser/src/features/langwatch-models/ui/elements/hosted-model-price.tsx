import { Box, Text, VStack } from "@langwatch/design-system/primitives";
import type { LangWatchHostedListedPrice } from "@langwatch/model-provider-contract";

import { hostedModelPriceOf } from "../../model/hosted-model-price.ts";

/** What a hosted model costs: each amount with the calls it covers, then what it is per. */
export function HostedModelPrice({
  price,
  today,
}: {
  price: LangWatchHostedListedPrice;
  /** The UTC day, `2026-12-15`. */
  today: string;
}) {
  const { amounts, per } = hostedModelPriceOf({ price, today });
  return (
    <VStack align="stretch" gap={1}>
      {amounts.map(({ amount, covers, starts }) => (
        <Box key={covers ?? amount}>
          <Text fontSize="sm">
            <Text as="span" fontWeight="semibold">
              {amount}
            </Text>
            {covers && (
              <>
                {" "}
                <Text as="span" fontSize="xs">
                  {covers}
                </Text>
              </>
            )}
          </Text>
          {starts && (
            <Text fontSize="xs" color="fg.muted">
              {starts}
            </Text>
          )}
        </Box>
      ))}
      <Text fontSize="xs" color="fg.muted">
        {per}
      </Text>
    </VStack>
  );
}

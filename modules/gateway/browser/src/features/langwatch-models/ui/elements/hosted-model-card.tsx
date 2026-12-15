import { Card } from "@langwatch/design-system/card";
import { CopyButton } from "@langwatch/design-system/copy-button";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type { LangWatchHostedModel } from "@langwatch/model-provider-contract";

import { HostedModelIcon } from "./hosted-model-icon.tsx";
import { HostedModelPrice } from "./hosted-model-price.tsx";

/** One hosted model: what it is, what it costs and, where the API reaches it, its id to copy. */
export function HostedModelCard({
  model,
  today,
}: {
  model: LangWatchHostedModel;
  /** The UTC day, which decides whether a price listed ahead has started. */
  today: string;
}) {
  return (
    <Card
      variant="panel"
      title={model.label}
      titleLevel={3}
      icon={<HostedModelIcon model={model} />}
      description={model.description}
      data-testid={`hosted-model-${model.job}`}
    >
      <VStack align="stretch" gap={2}>
        <HStack gap={1} justify="space-between">
          <InlineCode fontSize="xs" whiteSpace="normal" overflowWrap="anywhere" textOverflow="clip">
            {model.id}
          </InlineCode>
          {model.offeredOnGateway && (
            <CopyButton
              value={model.id}
              label="Model id"
              size="xs"
              aria-label={`Copy ${model.label} id`}
            />
          )}
        </HStack>
        <HostedModelPrice price={model.listedPrice} today={today} />
        {!model.offeredOnGateway && (
          <Text fontSize="xs" color="fg.muted">
            Used inside LangWatch. Not available through the API.
          </Text>
        )}
      </VStack>
    </Card>
  );
}

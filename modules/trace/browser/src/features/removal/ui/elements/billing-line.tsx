import { HStack, Icon, Text } from "@langwatch/design-system/primitives";
import { Receipt } from "lucide-react";

/** The line every remove dialog and the Data deletion page carry: removing never lowers usage. */
export function BillingLine({ text }: { text: string }) {
  return (
    <HStack gap={2} align="center" color="fg.muted" data-testid="removal-billing-line">
      <Icon as={Receipt} boxSize={3.5} flexShrink={0} />
      <Text textStyle="xs">{text}</Text>
    </HStack>
  );
}

import { HStack, Icon, Text } from "@langwatch/design-system/primitives";
import { Info, Receipt } from "lucide-react";

/** The line every remove dialog and the Data deletion page carry: removing never lowers usage. */
export function BillingLine({ text }: { text: string }) {
  return (
    <HStack gap={2} align="center" color="fg.muted" data-testid="removal-billing-line">
      <Icon as={Receipt} boxSize={3.5} flexShrink={0} />
      <Text textStyle="xs">{text}</Text>
    </HStack>
  );
}

/** What a deletion leaves behind, under the billing line of the Data deletion page. */
export function KeptLine({ text }: { text: string }) {
  return (
    <HStack gap={2} align="start" color="fg.muted" data-testid="removal-kept-line">
      <Icon as={Info} boxSize={3.5} flexShrink={0} marginTop="2px" />
      <Text textStyle="xs">{text}</Text>
    </HStack>
  );
}

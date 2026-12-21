/**
 * What a widget draws when its queries name data past the board's Data from: no run, and why
 * (ADR-003, Revisions R9).
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Center, Text, VStack } from "@langwatch/design-system/primitives";

export function OutsideDataFrom({
  copy,
}: {
  /** From `outsideDataFromMessage`, which names only the projects the reader can read. */
  copy: Readonly<{ title: string; message: string }>;
}) {
  return (
    <Center height="full" minHeight="120px" paddingX={6} data-testid="outside-data-from">
      <VStack gap={1} maxWidth="sm" textAlign="center">
        <Text textStyle="bodySm" fontWeight="medium">
          {copy.title}
        </Text>
        <Text textStyle="caption" color="fg.muted">
          {copy.message}
        </Text>
      </VStack>
    </Center>
  );
}

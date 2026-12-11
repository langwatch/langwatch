/**
 * What a widget draws when its queries name data past the board's Data from: no run, and why
 * (ADR-003, Revisions R9).
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Center, Text, VStack } from "@langwatch/design-system/primitives";

import { OUTSIDE_DATA_FROM_ERROR } from "../../model/board-data-from.ts";

export function OutsideDataFrom() {
  return (
    <Center height="full" minHeight="120px" paddingX={6} data-testid="outside-data-from">
      <VStack gap={1} maxWidth="sm" textAlign="center">
        <Text textStyle="bodySm" fontWeight="medium">
          {OUTSIDE_DATA_FROM_ERROR.title}
        </Text>
        <Text textStyle="caption" color="fg.muted">
          {OUTSIDE_DATA_FROM_ERROR.message}
        </Text>
      </VStack>
    </Center>
  );
}

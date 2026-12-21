import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { forwardRef } from "react";

import { MAX_COMPARED } from "../../../model/experiments/experiment-compare-selection.ts";

/**
 * The floating "Ask Langy" launcher sits 20px from the bottom edge and is 46px tall. The bar stays
 * above it (and keeps that room when it rests at the end of the page) so Compare and Clear are
 * never covered, at any width.
 */
const ABOVE_LAUNCHER = "80px";

/**
 * The pick so far, nothing when empty: how many, a way to compare once there are two, and a way
 * to start over.
 */
export const ExperimentCompareBar = forwardRef<
  HTMLButtonElement,
  { count: number; onCompare: () => void; onClear: () => void }
>(function ExperimentCompareBar({ count, onCompare, onClear }, ref) {
  if (count === 0) return null;
  return (
    <HStack
      as="section"
      aria-label="Comparison"
      gap={3}
      paddingX={4}
      paddingY={2}
      borderWidth="1px"
      borderColor="border.muted"
      borderRadius="lg"
      bg="bg.panel"
      boxShadow="md"
      position="sticky"
      bottom={ABOVE_LAUNCHER}
      marginBottom={ABOVE_LAUNCHER}
      zIndex="sticky"
    >
      <Text textStyle="bodySm" fontWeight="medium">
        {count} selected
      </Text>
      {count >= MAX_COMPARED && (
        <Text textStyle="bodySm" color="fg.muted">
          {MAX_COMPARED} is the most you can compare
        </Text>
      )}
      <Button
        ref={ref}
        size="sm"
        marginStart="auto"
        disabled={count < 2}
        title={count < 2 ? "Pick at least two experiments" : undefined}
        onClick={onCompare}
      >
        Compare
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear}>
        Clear
      </Button>
    </HStack>
  );
});

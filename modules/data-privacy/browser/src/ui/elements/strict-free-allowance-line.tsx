import { Progress, Text, VStack } from "@langwatch/design-system/primitives";

import {
  type FreeAllowanceView,
  STRICT_FIRST_DOLLAR_FREE,
} from "../../model/pii-strict-free-allowance.ts";

/** Under Strict's price: the free $1.00 on offer, or what is left of it with a small meter. */
export function StrictFreeAllowanceLine({ view }: { view: FreeAllowanceView }) {
  if (view.kind === "offer") {
    return (
      <Text fontSize="sm" fontWeight="600" color="fg">
        {STRICT_FIRST_DOLLAR_FREE}
      </Text>
    );
  }
  if (view.kind !== "counting") return null;
  return (
    <VStack align="stretch" gap={1} maxWidth="240px">
      <Text fontSize="sm" fontWeight="600" color="fg">
        {view.label}
      </Text>
      <Progress.Root value={view.percentLeft} size="xs" colorPalette="orange">
        <Progress.Track aria-label="Free allowance left">
          <Progress.Range />
        </Progress.Track>
      </Progress.Root>
    </VStack>
  );
}

/** One example of a judge: what was judged, what it should be and why, with what acts on it. */
import { HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import type { ReviewExampleRow } from "../../model/online-evaluation-review.ts";

export function JudgeExampleLine({
  example,
  warning,
  children,
}: {
  example: ReviewExampleRow;
  /** Why the judge does not use it, when it does not. */
  warning?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <HStack gap={3} width="full" data-testid="review-example">
      <VStack align="stretch" gap={0} flex={1} minWidth={0}>
        <Text textStyle="sm" truncate title={example.text}>
          {example.text || "You cannot read what was judged."}
        </Text>
        <Text textStyle="xs" color="fg.muted">
          {[`Should be ${example.expected}`, example.note].filter(Boolean).join(". ")}
        </Text>
        {warning && (
          <Text textStyle="xs" color="orange.fg">
            {warning}
          </Text>
        )}
      </VStack>
      {children}
    </HStack>
  );
}

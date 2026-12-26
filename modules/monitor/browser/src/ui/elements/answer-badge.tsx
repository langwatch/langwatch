import { Badge, Text, VStack } from "@langwatch/design-system/primitives";

import type { AnswerView } from "../../model/judge-test-rows.ts";
import { VERDICT_PALETTE } from "../../model/judge-verdict.ts";

/** A row's answer, and what it was before when it changed. */
export function AnswerBadge({ view, isStale }: { view: AnswerView; isStale: boolean }) {
  return (
    <VStack align="start" gap={0.5} opacity={isStale ? 0.45 : 1}>
      <Badge
        colorPalette={VERDICT_PALETTE[view.tone]}
        maxWidth="full"
        truncate
        data-testid="judge-test-answer"
        data-stale={isStale || undefined}
      >
        {view.text}
      </Badge>
      {view.was !== undefined && (
        <Text textStyle="2xs" color="fg.muted">
          was {view.was}
        </Text>
      )}
    </VStack>
  );
}

import { Text, VStack } from "@langwatch/design-system/primitives";

import type { AnswerView, JudgeTestResultRow } from "../../model/judge-test-rows.ts";
import { VERDICT_PALETTE } from "../../model/judge-verdict.ts";
import { RunVerdictBadge } from "./run-verdict-badge.tsx";

/** A row's answer, which says why on hover, and what it was before when it changed. */
export function AnswerBadge({
  view,
  result,
  isStale,
}: {
  view: AnswerView;
  result: JudgeTestResultRow;
  isStale: boolean;
}) {
  return (
    <VStack align="start" gap={0.5} opacity={isStale ? 0.45 : 1} data-stale={isStale || undefined}>
      <RunVerdictBadge
        text={view.text}
        palette={VERDICT_PALETTE[view.tone]}
        run={result}
        testId="judge-test-answer"
      />
      {view.was !== undefined && (
        <Text textStyle="2xs" color="fg.muted">
          was {view.was}
        </Text>
      )}
    </VStack>
  );
}

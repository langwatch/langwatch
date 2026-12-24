/** The small pieces the list and the Results tab share: the result bar, cost and engine badge. */

import { MeterBar } from "@langwatch/design-system/meter-bar";
import { Badge, HStack, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";

import {
  costHintOf,
  costWordsOf,
  type EngineBadge,
  type WeekResult,
} from "../../model/online-evaluation-results-words.ts";

/** A thin bar of the result's parts beside its words; words alone when there is no bar. */
export function ResultBar({ result, testId }: { result: WeekResult; testId?: string }) {
  return (
    <HStack gap={3} minWidth={0} data-testid={testId}>
      {result.bar.length > 0 && <MeterBar width="120px" height="6px" segments={result.bar} />}
      <Text textStyle="sm" color={result.waiting ? "fg.muted" : "fg"} truncate>
        {result.text}
      </Text>
    </HStack>
  );
}

/** Cost as the viewer may read it; "Hidden" and "Not recorded" say why on hover. */
export function CostWords({
  costUsd,
  canViewCost,
  testId,
}: {
  costUsd: number | null;
  canViewCost: boolean;
  testId?: string;
}) {
  const cost = costWordsOf({ costUsd, canViewCost });
  if (cost.known) {
    return (
      <Text textStyle="sm" fontVariantNumeric="tabular-nums" data-testid={testId}>
        {cost.text}
      </Text>
    );
  }
  return (
    <Tooltip content={costHintOf({ canViewCost })} showArrow>
      <Text textStyle="sm" color="fg.muted" data-testid={testId}>
        {cost.text}
      </Text>
    </Tooltip>
  );
}

export function EngineChip({ engine }: { engine: EngineBadge | null }) {
  if (!engine) return null;
  return (
    <Badge colorPalette={engine.palette} variant="subtle">
      {engine.name}
    </Badge>
  );
}

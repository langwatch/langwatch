/** The small pieces the list and the Results tab share: the result bar, cost and engine badge. */

import { MeterBar } from "@langwatch/design-system/meter-bar";
import { Badge, Box, HStack, Text } from "@langwatch/design-system/primitives";
import { ProviderIcon } from "@langwatch/design-system/provider-icons";
import { Tooltip } from "@langwatch/design-system/tooltip";
import {
  Brain,
  Bot,
  Code,
  ScanFace,
  Shapes,
  Shield,
  Sigma,
  Zap,
  type LucideIcon,
} from "lucide-react";

import { modelNameOf } from "../../model/online-evaluation-list-row.ts";
import {
  costHintOf,
  costWordsOf,
  type EngineBadge,
  type EngineBadgeKind,
  type WeekResult,
} from "../../model/online-evaluation-results-words.ts";

/** A thin bar of the result's parts beside its words; words alone when there is no bar. */
export function ResultBar({ result, testId }: { result: WeekResult; testId?: string }) {
  return (
    <HStack gap={2.5} minWidth={0} data-testid={testId}>
      {result.bar.length > 0 && (
        <Box flexShrink={0}>
          <MeterBar width="120px" height="8px" segments={result.bar} data-testid="result-bar" />
        </Box>
      )}
      <Text
        textStyle="xs"
        color={result.waiting ? "fg.subtle" : "fg.muted"}
        fontVariantNumeric="tabular-nums"
        title={result.text}
      >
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
      <Text
        textStyle="bodySm"
        color="fg.muted"
        fontVariantNumeric="tabular-nums"
        data-testid={testId}
      >
        {cost.text}
      </Text>
    );
  }
  return (
    <Tooltip content={costHintOf({ canViewCost })} showArrow>
      <Text textStyle="bodySm" color="fg.subtle" data-testid={testId}>
        {cost.text}
      </Text>
    </Tooltip>
  );
}

/** Each engine's icon, the same ones the editor's engine picker draws. */
const ENGINE_ICONS: Record<EngineBadgeKind, LucideIcon> = {
  llm_judge: Brain,
  decision: Zap,
  agent: Bot,
  code: Code,
  query: Sigma,
  specialised: Shield,
  topics: Shapes,
  pii: ScanFace,
};

export function EngineChip({ engine }: { engine: EngineBadge | null }) {
  if (!engine) return null;
  const Icon = ENGINE_ICONS[engine.kind];
  return (
    <Badge
      colorPalette={engine.palette}
      variant="subtle"
      borderRadius="full"
      paddingX={2}
      gap={1.5}
      data-testid="engine-chip"
    >
      <Icon size={12} aria-hidden />
      {engine.name}
    </Badge>
  );
}

/** The models an evaluation calls, each with its provider's mark and the name a person reads. */
export function ModelWords({ models, testId }: { models: readonly string[]; testId?: string }) {
  if (models.length === 0) return null;
  const names = models.map(modelNameOf).join(", ");
  return (
    <HStack gap={1.5} minWidth={0} maxWidth="100%" title={models.join(", ")} data-testid={testId}>
      {models[0] && <ProviderIcon model={models[0]} size="compact" />}
      <Text textStyle="xs" color="fg.muted" truncate>
        {names}
      </Text>
    </HStack>
  );
}

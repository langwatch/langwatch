/** The small pieces the list and the Results tab share: the result bar, cost and engine badge. */

import { MeterBar } from "@langwatch/design-system/meter-bar";
import { ModelPill } from "@langwatch/design-system/model-pill";
import { Badge, Box, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { ProviderIcon } from "@langwatch/design-system/provider-icons";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { isJudgeRoutedModelId } from "@langwatch/model-provider-contract";
import {
  Brain,
  Bot,
  Code,
  Layers,
  ListTree,
  MessagesSquare,
  ScanFace,
  Shapes,
  Shield,
  Workflow,
  Sigma,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { isRetiredModel, modelNameOf } from "../../model/decision-models.ts";
import {
  costHintOf,
  costWordsOf,
  type EngineBadge,
  type EngineBadgeKind,
  levelNameOf,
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
  workflow: Workflow,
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
      flexShrink={0}
      data-testid="engine-chip"
    >
      <Icon size={12} aria-hidden />
      {engine.name}
    </Badge>
  );
}

/** Each level's icon: a trace's span tree, a conversation's messages, a batch's stack. */
const LEVEL_ICONS: Record<string, LucideIcon> = {
  Trace: ListTree,
  Conversation: MessagesSquare,
  Batch: Layers,
};

/** The level an evaluation judges, with its icon. */
export function LevelWords({ level, testId }: { level: string; testId?: string }) {
  const name = levelNameOf(level);
  const Icon = LEVEL_ICONS[name] ?? ListTree;
  return (
    <HStack gap={1.5} color="fg.muted" data-testid={testId}>
      <Icon size={14} aria-hidden />
      <Text textStyle="bodySm">{name}</Text>
    </HStack>
  );
}

/** The level as a quiet chip with its icon, beside the engine chip in a page header. */
export function LevelChip({ level }: { level: string }) {
  const name = levelNameOf(level);
  const Icon = LEVEL_ICONS[name] ?? ListTree;
  return (
    <Badge colorPalette="gray" variant="subtle" paddingX={2} gap={1.5} data-testid="level-chip">
      <Icon size={12} aria-hidden />
      {name}
    </Badge>
  );
}

/**
 * The list's week: the trend graph the list always had (a line, or a strip of labels) beside
 * two lines of words, the result first and what it was over under it.
 */
export function WeekTrend({
  graph,
  headline,
  detail,
  waiting,
  title,
  testId,
}: {
  graph: ReactNode;
  headline: string;
  detail: string;
  waiting: boolean;
  title: string;
  testId?: string;
}) {
  return (
    <HStack gap={2} minWidth={0} maxWidth="full" title={title} data-testid={testId}>
      {graph}
      <VStack align="start" gap={0} minWidth={0}>
        <Text
          textStyle="bodySm"
          fontWeight="medium"
          color={waiting ? "fg.subtle" : "fg"}
          fontVariantNumeric="tabular-nums"
          truncate
          maxWidth="100%"
          data-testid={testId && `${testId}-headline`}
        >
          {headline}
        </Text>
        <Text
          textStyle="xs"
          color="fg.subtle"
          fontVariantNumeric="tabular-nums"
          truncate
          maxWidth="100%"
          data-testid={testId && `${testId}-detail`}
        >
          {detail}
        </Text>
      </VStack>
    </HStack>
  );
}

/** The models an evaluation calls, each with its provider's mark and the name a person reads. */
export function ModelWords({
  models,
  isJudgeRouted,
  testId,
}: {
  models: readonly string[];
  /** Whether LangWatch's judge router answers for the organization; undefined until it is read. */
  isJudgeRouted: boolean | undefined;
  testId?: string;
}) {
  if (models.length === 0) return null;
  if (isJudgeRouted === undefined && models.some(isJudgeRoutedModelId)) {
    return <Skeleton height="20px" width="150px" />;
  }
  const nameOf = (modelId: string) =>
    modelNameOf({ modelId, isJudgeRouted: isJudgeRouted === true });
  const names = models.map(nameOf).join(", ");
  const ids = models.map((model) => (isRetiredModel(model) ? nameOf(model) : model));
  const first = models[0];
  return (
    <ModelPill
      name={names}
      title={ids.join(", ")}
      icon={first && !isRetiredModel(first) && <ProviderIcon model={first} size="compact" />}
      data-testid={testId}
    />
  );
}

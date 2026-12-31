import { Card } from "@langwatch/design-system/card";
import { Badge, HStack, Text, VStack } from "@langwatch/design-system/primitives";

/**
 * One of the project's saved evaluators: the whole card opens a new online evaluation on it, so a
 * second evaluation can run the same evaluator on another scope or schedule.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  savedEngineChipOf,
  usedByLineOf,
  type SavedEvaluatorEntry,
} from "../../model/online-evaluation-templates.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";

export function SavedEvaluatorCard({ entry, href }: { entry: SavedEvaluatorEntry; href: string }) {
  const engine = savedEngineChipOf(entry.judge);
  return (
    <Card
      padding="md"
      data-testid={`saved-evaluator-card-${entry.id}`}
      opener={
        <MonitorLink
          href={href}
          aria-label={`Start from ${entry.name}`}
          data-testid={`saved-evaluator-open-${entry.id}`}
        />
      }
    >
      <VStack align="stretch" gap={2} height="full">
        <HStack gap={2} rowGap={1} flexWrap="wrap">
          <Badge size="md" variant="subtle" colorPalette={engine.palette} borderRadius="full">
            {engine.name}
          </Badge>
          <Text textStyle="md" fontWeight="medium">
            {entry.name}
          </Text>
        </HStack>
        <Text textStyle="sm" color="fg.muted">
          {usedByLineOf(entry)}
        </Text>
      </VStack>
    </Card>
  );
}

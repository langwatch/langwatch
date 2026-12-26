import { Card } from "@langwatch/design-system/card";
import { Badge, Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
/**
 * One of the project's saved evaluators: the whole card opens a new online evaluation on it, so a
 * second evaluation can run the same evaluator on another scope or schedule.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { ArrowRight } from "lucide-react";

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
      <VStack align="stretch" gap={2} height="full" className="group">
        <HStack justify="space-between" gap={2}>
          <Badge size="md" variant="subtle" colorPalette={engine.palette} borderRadius="full">
            {engine.name}
          </Badge>
          <Box
            color="fg.subtle"
            opacity={0}
            transition="opacity 150ms ease"
            _groupHover={{ opacity: 1 }}
            aria-hidden
          >
            <ArrowRight size={16} />
          </Box>
        </HStack>
        <Text textStyle="md" fontWeight="medium" lineHeight="1.35" flex={1}>
          {entry.name}
        </Text>
        <Text
          textStyle="xs"
          color="fg.muted"
          borderTopWidth="1px"
          borderColor="border.muted"
          paddingTop={2.5}
          marginTop={1}
        >
          {usedByLineOf(entry)}
        </Text>
      </VStack>
    </Card>
  );
}

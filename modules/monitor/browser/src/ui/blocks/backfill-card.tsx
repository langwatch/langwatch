/** How far an online evaluation's backfill got, with its stop, or why it ended. ADR-277. */
import { Card } from "@langwatch/design-system/card";
import {
  Badge,
  Button,
  HStack,
  Progress,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";

import type { BackfillCardWords } from "../../model/online-evaluation-backfill-words.ts";

export function BackfillCard({
  words: { title, line, reason, tone, percent },
  isRunning,
  onStop,
  isStopping,
}: {
  words: BackfillCardWords;
  isRunning: boolean;
  /** Absent for a member who may not stop it. */
  onStop?: () => void;
  isStopping: boolean;
}) {
  return (
    <Card data-testid="backfill-card">
      <VStack align="stretch" gap={2}>
        <HStack gap={3}>
          <Badge colorPalette={tone} variant="subtle">
            Backfill
          </Badge>
          <Text fontWeight="semibold">{title}</Text>
          <Spacer />
          {isRunning && onStop && (
            <Button
              size="xs"
              variant="outline"
              onClick={onStop}
              loading={isStopping}
              data-testid="backfill-stop"
            >
              Stop
            </Button>
          )}
        </HStack>
        {isRunning && (
          <Progress.Root value={percent} size="xs" colorPalette="blue" aria-label={title}>
            <Progress.Track>
              <Progress.Range />
            </Progress.Track>
          </Progress.Root>
        )}
        <Text
          textStyle="sm"
          color="fg.muted"
          fontVariantNumeric="tabular-nums"
          data-testid="backfill-line"
        >
          {line}
        </Text>
        {reason && (
          <Text textStyle="sm" data-testid="backfill-reason">
            {reason}
          </Text>
        )}
      </VStack>
    </Card>
  );
}

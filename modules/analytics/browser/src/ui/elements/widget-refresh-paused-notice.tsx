/** A card that stopped following the dashboard's auto-refresh says so, under its chart or error. */

import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { RotateCcw } from "lucide-react";

export function WidgetRefreshPausedNotice({
  message,
  onRetryNow,
}: {
  message: string;
  /** Runs the widget now; absent where the card already offers its own Retry. */
  onRetryNow?: (() => void) | undefined;
}) {
  return (
    <HStack
      as="output"
      gap={2}
      paddingX={3}
      paddingY={1.5}
      flexShrink={0}
      data-testid="widget-refresh-paused"
    >
      <Text textStyle="caption" color="fg.muted" flex={1} minWidth={0} lineClamp={2}>
        {message}
      </Text>
      {onRetryNow && (
        <Button size="xs" variant="ghost" onClick={onRetryNow}>
          <RotateCcw size={13} aria-hidden />
          Retry now
        </Button>
      )}
    </HStack>
  );
}

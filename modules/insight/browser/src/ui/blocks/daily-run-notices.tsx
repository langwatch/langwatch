/**
 * The quiet line over the inbox for each board whose newest daily run failed or never
 * finished: one sentence of what happened and when it runs again. Nothing to act on, so no button.
 */

import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { CalendarX } from "lucide-react";

import type { DailyRunNotice } from "../../model/daily-run-notice.ts";

export function DailyRunNotices({ notices }: { notices: readonly DailyRunNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <VStack
      as="ul"
      aria-label="Daily runs that failed or never finished"
      align="stretch"
      gap={1.5}
      marginBottom={4}
      listStyleType="none"
      data-testid="insights-daily-run-notices"
    >
      {notices.map((notice) => (
        <HStack
          as="li"
          key={notice.key}
          align="flex-start"
          gap={2}
          paddingX={3}
          paddingY={2}
          borderWidth="1px"
          borderColor="border.muted"
          borderRadius="md"
          background="bg.panel"
        >
          <Box as="span" color="orange.fg" paddingTop="3px" flexShrink={0}>
            <CalendarX size={14} aria-hidden />
          </Box>
          <Text textStyle="bodySm" color="fg.muted">
            {notice.text}
          </Text>
        </HStack>
      ))}
    </VStack>
  );
}

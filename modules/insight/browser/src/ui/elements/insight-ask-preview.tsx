import { Box, Text, VStack } from "@langwatch/design-system/primitives";

/** One action's prompt, with the id its button names as its description. */
export type InsightAsk = Readonly<{ promptId: string; label: string; prompt: string }>;

/**
 * What each action would ask Langy, word for word, shown before any click: Langy wrote it, so
 * the person reads it first. Set as a quote under the buttons; a long one scrolls in place.
 */
export function InsightAskPreview({ asks }: { asks: readonly InsightAsk[] }) {
  return (
    <Box
      as="figure"
      aria-label="What Langy will be asked"
      marginTop={2.5}
      maxWidth="640px"
      borderLeftWidth="2px"
      borderColor="border.emphasized"
      paddingLeft={3}
    >
      <Text as="figcaption" textStyle="caption" color="fg.muted">
        What Langy will be asked
      </Text>
      <VStack align="stretch" gap={2} marginTop={1} maxHeight="220px" overflowY="auto">
        {asks.map((ask) => (
          <Box key={ask.promptId}>
            <Text textStyle="caption" fontWeight="semibold" color="fg">
              {ask.label}
            </Text>
            <Text id={ask.promptId} textStyle="bodySm" color="fg.muted" whiteSpace="pre-wrap">
              {ask.prompt}
            </Text>
          </Box>
        ))}
      </VStack>
    </Box>
  );
}

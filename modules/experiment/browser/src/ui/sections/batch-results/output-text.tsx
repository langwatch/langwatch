/** A target's output as text, the way the results table's cells and the metrics dots draw it. */
import { Box, Text } from "@langwatch/design-system/primitives";

export const OutputText = ({ text, isTruncated }: { text: string; isTruncated: boolean }) => (
  <Text textStyle="bodySm" whiteSpace="pre-wrap" wordBreak="break-word">
    {text}
    {isTruncated && (
      <Box as="span" color="fg.subtle" textStyle="micro" marginLeft={1}>
        (truncated)
      </Box>
    )}
  </Text>
);

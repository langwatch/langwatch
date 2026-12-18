import { Box, Text } from "@langwatch/design-system/primitives";
import type { InsightDraft } from "@langwatch/insight-contract";

/**
 * The text an action would send, shown for the person to read before they click: its header
 * ("To: … / Re: …") over the body, kept as written. A long draft scrolls inside the box.
 */
export function InsightDraftPreview({ draft }: { draft: InsightDraft }) {
  return (
    <Box
      as="figure"
      aria-label="Draft"
      marginTop={3}
      maxWidth="640px"
      borderWidth="1px"
      borderColor="border"
      borderRadius="lg"
      background="bg.subtle"
      overflow="hidden"
    >
      {draft.header && (
        <Text
          as="figcaption"
          paddingX={3}
          paddingY={1.5}
          borderBottomWidth="1px"
          borderColor="border.muted"
          textStyle="caption"
          color="fg.muted"
          whiteSpace="pre-wrap"
        >
          {draft.header}
        </Text>
      )}
      <Text
        paddingX={3}
        paddingY={2.5}
        maxHeight="220px"
        overflowY="auto"
        textStyle="bodySm"
        color="fg"
        whiteSpace="pre-wrap"
      >
        {draft.body}
      </Text>
    </Box>
  );
}

import { Box, HStack, Text } from "@langwatch/design-system/primitives";

import { SavedModelNotice } from "../../../../behavior/lent-model-provider.tsx";
import type { WireVersionedPrompt } from "../../../../model/wire-versioned-prompt.ts";
import { getDisplayHandle, OrganizationBadge } from "../../../../prompt-reference.ts";
import { PublishedPromptActions } from "./published-prompt-actions.tsx";

interface PublishedPromptContentProps {
  promptId: string;
  promptHandle: string | null;
  prompt?: WireVersionedPrompt | null;
}

/**
 * Renders a published prompt list item with handle and actions.
 * Single Responsibility: display a published prompt's handle and action menu in the sidebar.
 */
export function PublishedPromptContent({
  promptId,
  promptHandle,
  prompt,
}: PublishedPromptContentProps) {
  return (
    <HStack
      justify="space-between"
      width="full"
      className="group"
      data-testid={`prompt-row-${promptHandle ?? promptId}`}
    >
      {prompt?.scope === "ORGANIZATION" && (
        <Box marginLeft="-3">
          <OrganizationBadge />
        </Box>
      )}
      <Text
        overflow="hidden"
        textOverflow="ellipsis"
        whiteSpace="nowrap"
        textStyle="bodySm"
        fontWeight="normal"
        flex={1}
      >
        {getDisplayHandle(promptHandle)}
      </Text>
      {prompt && <SavedModelNotice models={[prompt.model]} isMark />}
      <PublishedPromptActions promptId={promptId} promptHandle={promptHandle} prompt={prompt} />
    </HStack>
  );
}

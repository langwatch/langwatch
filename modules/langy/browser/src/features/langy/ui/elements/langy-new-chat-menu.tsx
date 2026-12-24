import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, IconButton, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";
import { type LucideIcon, SquarePen } from "lucide-react";
import { useState } from "react";

import { LANGY_VISIBILITY_LOOK } from "./langy-visibility-look.ts";

/** What New chat starts; without a visibility the new chat takes the default. */
export type LangyNewChatHandler = (options?: { visibility?: LangyConversationVisibility }) => void;

const KINDS: {
  visibility: LangyConversationVisibility;
  icon: LucideIcon;
  label: string;
  description: string;
}[] = [
  {
    visibility: LANGY_CONVERSATION_VISIBILITY.TEAM,
    icon: LANGY_VISIBILITY_LOOK[LANGY_CONVERSATION_VISIBILITY.TEAM].icon,
    label: "New team conversation",
    description: "Shared between the team and Langy.",
  },
  {
    visibility: LANGY_CONVERSATION_VISIBILITY.PRIVATE,
    icon: LANGY_VISIBILITY_LOOK[LANGY_CONVERSATION_VISIBILITY.PRIVATE].icon,
    label: "Private conversation",
    description: "Just you and Langy.",
  },
];

/**
 * The header's New chat: where team is on offer it asks which kind to start, team first and the
 * default (ADR-232, decision 10); anywhere else it starts a chat at once, as it always has.
 * Spec: specs/langy/team-conversation.feature
 */
export function LangyNewChatMenu({
  canTeam,
  onNewChat,
}: {
  /** The server said team conversations are on offer here; false until it has answered. */
  canTeam: boolean;
  onNewChat: LangyNewChatHandler;
}) {
  // Re-highlighted on every open, so Enter always starts the default.
  const [highlighted, setHighlighted] = useState<string | null>(null);

  if (!canTeam) {
    return (
      <Tooltip content="New chat" positioning={{ placement: "bottom" }}>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="New chat"
          color="fg.muted"
          onClick={() => onNewChat()}
        >
          <SquarePen size={15} />
        </IconButton>
      </Tooltip>
    );
  }

  return (
    <Menu.Root
      positioning={{ placement: "bottom-end" }}
      highlightedValue={highlighted}
      onHighlightChange={({ highlightedValue }) => setHighlighted(highlightedValue)}
      onOpenChange={({ open }) => {
        if (open) setHighlighted(LANGY_CONVERSATION_VISIBILITY.TEAM);
      }}
    >
      {/* TriggerAnchor gives Tooltip and Menu.Trigger a node each: both clone their `id`. */}
      <Tooltip content="New chat" positioning={{ placement: "bottom" }}>
        <TriggerAnchor>
          <Menu.Trigger asChild>
            <IconButton size="xs" variant="ghost" aria-label="New chat" color="fg.muted">
              <SquarePen size={15} />
            </IconButton>
          </Menu.Trigger>
        </TriggerAnchor>
      </Tooltip>
      <Menu.Content width="270px" padding={1}>
        {KINDS.map(({ visibility, icon: Icon, label, description }) => (
          <Menu.Item
            key={visibility}
            value={visibility}
            alignItems="flex-start"
            paddingX="9px"
            paddingY={2}
            borderRadius="md"
            onClick={() => onNewChat({ visibility })}
          >
            <HStack gap={2.5} align="flex-start" width="full">
              <Box color="fg.muted" marginTop="2px" flexShrink={0}>
                <Icon size={14} />
              </Box>
              <Box minWidth={0}>
                <Text textStyle="sm" fontWeight="500" color="fg">
                  {label}
                </Text>
                <Text textStyle="xs" color="fg.subtle">
                  {description}
                </Text>
              </Box>
            </HStack>
          </Menu.Item>
        ))}
      </Menu.Content>
    </Menu.Root>
  );
}

/**
 * The card's ⋯ menu: what the row used to show as buttons (chat, copy, still relevant, not
 * useful), and what the person's own agent needs to read this insight.
 */

import { Menu } from "@langwatch/design-system/menu";
import { IconButton } from "@langwatch/design-system/primitives";
import type { InsightFolder } from "@langwatch/insight-contract";
import {
  Bot,
  Clock3,
  Copy,
  Ellipsis,
  Hash,
  type LucideIcon,
  MessageCircleMore,
  ThumbsDown,
} from "lucide-react";

export type InsightCardMenuActions = {
  onChat: () => void;
  onCopy: () => void;
  onKeep: () => void;
  onNotUseful: () => void;
  onCopyDirections: () => void;
  onCopyId: () => void;
};

export function InsightCardMenu({
  title,
  folder,
  actions,
}: {
  /** The insight's title, so each card's menu button is told apart. */
  title: string;
  folder: InsightFolder;
  actions: InsightCardMenuActions;
}) {
  return (
    <Menu.Root positioning={{ placement: "bottom-end", gutter: 4 }}>
      <Menu.Trigger asChild>
        <IconButton
          size="xs"
          variant="ghost"
          color="fg.subtle"
          aria-label={`More for "${title}"`}
          title="More"
        >
          <Ellipsis size={15} aria-hidden />
        </IconButton>
      </Menu.Trigger>
      <Menu.Content minWidth="240px">
        <MenuEntry value="chat" icon={MessageCircleMore} onClick={actions.onChat}>
          Chat about it
        </MenuEntry>
        <MenuEntry value="copy" icon={Copy} onClick={actions.onCopy}>
          Copy
        </MenuEntry>
        {(folder === "stale" || folder === "postponed") && (
          <MenuEntry value="keep" icon={Clock3} onClick={actions.onKeep}>
            Still relevant
          </MenuEntry>
        )}
        {folder !== "archived" && (
          <MenuEntry value="not-useful" icon={ThumbsDown} onClick={actions.onNotUseful}>
            Not useful
          </MenuEntry>
        )}
        <Menu.Separator />
        <MenuEntry value="copy-directions" icon={Bot} onClick={actions.onCopyDirections}>
          Copy directions for your agent
        </MenuEntry>
        <MenuEntry value="copy-id" icon={Hash} onClick={actions.onCopyId}>
          Copy insight ID
        </MenuEntry>
      </Menu.Content>
    </Menu.Root>
  );
}

function MenuEntry({
  value,
  icon: Icon,
  onClick,
  children,
}: {
  value: string;
  icon: LucideIcon;
  onClick: () => void;
  children: string;
}) {
  return (
    <Menu.Item value={value} onClick={onClick}>
      <Icon size={14} aria-hidden />
      {children}
    </Menu.Item>
  );
}

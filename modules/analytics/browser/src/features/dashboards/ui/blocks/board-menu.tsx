/**
 * A board's "⋮" menu with what this member may do: Rename, Move to product…, Star on…,
 * Duplicate, Add to or Remove from sidebar, Remove from <area>, Delete; library and sidebar rows
 * draw it. Hidden until its row is hovered or holds focus (`revealsBoardMenu`), and while open.
 */

import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, IconButton, Text } from "@langwatch/design-system/primitives";
import {
  Copy,
  FolderInput,
  ListMinus,
  MoreVertical,
  Pencil,
  Star,
  StarOff,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";

import type {
  BoardMenuActions,
  BoardMenuMove,
  SidebarStarring,
} from "../../model/organization-library.ts";

/**
 * Spread on the row that holds the menu, so hovering or keyboard focus in the row shows it.
 * Not `:focus-within`: a clicked link keeps focus after navigating, so the open row kept its "⋮".
 */
export const revealsBoardMenu = {
  css: { "&:hover .board-menu, &:has(:focus-visible) .board-menu": { opacity: 1 } },
};

export function BoardMenu({
  name,
  actions,
  starOn,
  isAlwaysShown = false,
}: {
  name: string;
  actions: BoardMenuActions;
  /**
   * The "Star on…" submenu's entries, drawn only once it opens.
   * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
   */
  starOn?: ReactNode;
  /** A table row shows its "⋮" at rest; a sidebar row only on hover or focus. */
  isAlwaysShown?: boolean;
}) {
  const {
    onRename,
    move,
    onDuplicate,
    duplicateLabel = "Duplicate",
    sidebar,
    area,
    remove,
  } = actions;
  return (
    <MenuFrame name={name} isAlwaysShown={isAlwaysShown}>
      {onRename && (
        <Menu.Item value="rename" onClick={onRename}>
          <MenuRow icon={<Pencil size={13} />}>Rename</MenuRow>
        </Menu.Item>
      )}
      {move && <MoveItem move={move} />}
      {starOn && <StarOnItem>{starOn}</StarOnItem>}
      {onDuplicate && (
        <Menu.Item value="duplicate" onClick={onDuplicate}>
          <MenuRow icon={<Copy size={13} />}>{duplicateLabel}</MenuRow>
        </Menu.Item>
      )}
      {sidebar && <SidebarItem sidebar={sidebar} />}
      {area && (
        <Menu.Item value="remove-from-area" onClick={area.onRemove}>
          <MenuRow icon={<ListMinus size={13} />}>{`Remove from ${area.label}`}</MenuRow>
        </Menu.Item>
      )}
      {remove && (
        <>
          <Menu.Separator />
          <DeleteItem onDelete={remove.onDelete} />
        </>
      )}
    </MenuFrame>
  );
}

/** Opens the move dialog; disabled with the reason where the member may only view. */
function MoveItem({ move }: { move: BoardMenuMove }) {
  const onMove = "onMove" in move ? move.onMove : void 0;
  return (
    <Menu.Item
      value="move"
      disabled={!onMove}
      title={"refusal" in move ? move.refusal : void 0}
      onClick={onMove}
    >
      <MenuRow icon={<FolderInput size={13} />}>Move to product…</MenuRow>
    </Menu.Item>
  );
}

/**
 * A submenu of the areas worth starring on, ticked where the board is in the member's own
 * sidebar. It stays open on a tick, so several areas are set in one visit.
 */
function StarOnItem({ children }: { children: ReactNode }) {
  return (
    <Menu.Root positioning={{ placement: "right-start", gutter: 2 }} lazyMount unmountOnExit>
      <Menu.TriggerItem value="star-on">
        <MenuRow icon={<Star size={13} />}>Star on…</MenuRow>
      </Menu.TriggerItem>
      <Menu.Content minWidth="208px" maxHeight="320px" overflowY="auto">
        {children}
      </Menu.Content>
    </Menu.Root>
  );
}

function SidebarItem({ sidebar }: { sidebar: SidebarStarring }) {
  return (
    <Menu.Item value="sidebar" onClick={sidebar.onToggle}>
      {sidebar.isStarred ? (
        <MenuRow icon={<StarOff size={13} />}>Remove from sidebar</MenuRow>
      ) : (
        <MenuRow icon={<Star size={13} />}>Add to sidebar</MenuRow>
      )}
    </Menu.Item>
  );
}

function DeleteItem({ onDelete }: { onDelete: (() => void) | undefined }) {
  return (
    <Menu.Item
      value="delete"
      color={onDelete ? "red.fg" : void 0}
      disabled={!onDelete}
      title={onDelete ? void 0 : "Your default dashboard can't be deleted"}
      onClick={onDelete}
    >
      <MenuRow icon={<Trash2 size={13} />}>Delete</MenuRow>
    </Menu.Item>
  );
}

function MenuFrame({
  name,
  isAlwaysShown,
  children,
}: {
  name: string;
  isAlwaysShown: boolean;
  children: ReactNode;
}) {
  return (
    <Box
      className="board-menu"
      display="flex"
      opacity={isAlwaysShown ? 1 : 0}
      transition="opacity 0.2s"
      css={{ "&:has([aria-expanded=true])": { opacity: 1 } }}
    >
      <Menu.Root>
        <Menu.Trigger asChild>
          <IconButton
            size="xs"
            variant="ghost"
            color="fg.subtle"
            _hover={{ color: "fg", background: "bg.muted" }}
            aria-label={`Actions for ${name}`}
          >
            <MoreVertical size={14} aria-hidden />
          </IconButton>
        </Menu.Trigger>
        <Menu.Content minWidth="188px">{children}</Menu.Content>
      </Menu.Root>
    </Box>
  );
}

function MenuRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <HStack width="full" gap={2} textStyle="bodySm">
      <Box as="span" display="flex" flexShrink={0}>
        {icon}
      </Box>
      <Text as="span" flex="1">
        {children}
      </Text>
    </HStack>
  );
}

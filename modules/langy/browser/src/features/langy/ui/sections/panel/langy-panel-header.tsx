import { Kbd } from "@langwatch/design-system/kbd";
import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, IconButton, Separator, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import {
  AppWindow,
  Braces,
  Check,
  History,
  LayoutGrid,
  type LucideIcon,
  Minus,
  MoreHorizontal,
  PanelLeftOpen,
  PanelRight,
  PictureInPicture2,
  Square,
  Waves,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  type LangyPanelEffect,
  type LangyPanelMode,
  useLangyStore,
} from "../../../../../behavior/langy.store.ts";
import { useLangyDevMode } from "../../../../../behavior/use-langy-dev-mode.ts";
import { LangyNewChatMenu, type LangyNewChatHandler } from "../../elements/langy-new-chat-menu.tsx";
import { AnimatedConversationTitle } from "../animated-conversation-title.tsx";
import { LangyNotificationsMenuGroup } from "../langy-notifications-menu-group.tsx";

/**
 * The panel's one-line header: the conversation's title, then its controls.
 * Spec: specs/langy/langy-panel-header.feature
 */
export function LangyPanelHeader({
  conversationTitle,
  teamMarker,
  workspaceChip,
  canTeam,
  onNewChat,
  onClose,
  historyOpen,
  onToggleHistory,
  devMode: _devMode,
  devDrawerOpen,
  onToggleDevDrawer,
}: {
  /** The conversation's GENERATED title, or null while it has none yet. */
  conversationTitle: string | null;
  /** The Team marker beside the title, present only while the open chat is a team one. */
  teamMarker?: ReactNode;
  /** The shared folder chip (ADR-129), which renders nothing while none is. */
  workspaceChip?: ReactNode;
  /** Team conversations are on offer, so New chat asks which kind to start. */
  canTeam: boolean;
  onNewChat: LangyNewChatHandler;
  onClose: () => void;
  /** The recents list has taken over the panel body. */
  historyOpen: boolean;
  onToggleHistory: () => void;
  /** Developer mode is on, so the inspector's control earns its place. */
  devMode: boolean;
  devDrawerOpen: boolean;
  onToggleDevDrawer: () => void;
}) {
  const panelMode = useLangyStore((s) => s.panelMode);
  const setPanelMode = useLangyStore((s) => s.setPanelMode);
  return (
    <>
      {/* One line, a chat app's header not a masthead. Identity leads as a label, not a control,
          truncating so it can never shove the rail off the edge. Minimise sits behind a divider
          so it is unmistakably the last control.
          Spec: platform/app/specs/langy/langy-panel-header.feature */}
      <HStack
        paddingTop="13px"
        paddingBottom="2.5"
        paddingLeft="3"
        paddingRight="2.5"
        gap={1}
        flexShrink={0}
      >
        <Box
          // With a marker the title gives up only the room it does not need, so the marker sits
          // right after it as in the team mock; the spacer below then pushes the rail right.
          flex={teamMarker ? "0 1 auto" : 1}
          minWidth={0}
          textStyle="sm"
          fontWeight="600"
          letterSpacing="-0.01em"
          lineHeight="1.25"
          color="fg"
          whiteSpace="nowrap"
          overflow="hidden"
          textOverflow="ellipsis"
        >
          {conversationTitle ? <AnimatedConversationTitle title={conversationTitle} /> : "Langy"}
        </Box>

        {teamMarker ? (
          <>
            {teamMarker}
            <Box flex={1} />
          </>
        ) : null}

        {workspaceChip}

        <HStack gap={0.5} flexShrink={0}>
          <LangyNewChatMenu canTeam={canTeam} onNewChat={onNewChat} />

          {/* History is a PLACE, not a menu: this swaps the panel body to the
              full-height recents list and back (see RecentChatsView). It stays
              a toggle rather than a one-way trip so the same control that took
              you there brings you back. */}
          <Tooltip
            content={historyOpen ? "Back to chat" : "Recent chats"}
            positioning={{ placement: "bottom" }}
          >
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="Recent chats"
              aria-pressed={historyOpen}
              color={historyOpen ? "orange.fg" : "fg.muted"}
              onClick={onToggleHistory}
            >
              <History size={15} />
            </IconButton>
          </Tooltip>

          {/* One-click layout toggle, present in BOTH modes: floating offers
              "Dock to side", docked offers "Float" (the reverse). The overflow
              menu still lists both explicitly. */}
          {panelMode === "floating" ? (
            <Tooltip content="Dock to side" positioning={{ placement: "bottom" }}>
              <IconButton
                size="xs"
                variant="ghost"
                aria-label="Dock to the side"
                color="fg.muted"
                onClick={() => setPanelMode("sidebar")}
              >
                <PanelRight size={15} />
              </IconButton>
            </Tooltip>
          ) : (
            <Tooltip content="Float" positioning={{ placement: "bottom" }}>
              <IconButton
                size="xs"
                variant="ghost"
                aria-label="Float the panel"
                color="fg.muted"
                onClick={() => setPanelMode("floating")}
              >
                <PictureInPicture2 size={15} />
              </IconButton>
            </Tooltip>
          )}

          <LangyOverflowMenu devDrawerOpen={devDrawerOpen} onToggleDevDrawer={onToggleDevDrawer} />

          {/* Says "minimise" since the panel stays mounted and sinks to a header sliver. */}
          <>
            <Box width="1px" alignSelf="stretch" marginY="1" marginX="3px" background="border" />

            <Tooltip
              content={
                <HStack gap={2}>
                  <Text>Minimise</Text>
                  <HStack gap={1}>
                    <Kbd>⌘</Kbd>
                    <Kbd>I</Kbd>
                  </HStack>
                </HStack>
              }
              positioning={{ placement: "bottom" }}
            >
              <IconButton
                size="xs"
                variant="ghost"
                aria-label="Minimise Langy"
                color="fg.muted"
                onClick={onClose}
              >
                <Minus size={15} />
              </IconButton>
            </Tooltip>
          </>
        </HStack>
      </HStack>
      <Separator />
    </>
  );
}

/**
 * The header's overflow — one `⋯` for everything that is a SETTING rather than an
 * action you take mid-conversation.
 */
function LangyOverflowMenu({
  devDrawerOpen,
  onToggleDevDrawer,
}: {
  devDrawerOpen: boolean;
  onToggleDevDrawer: () => void;
}) {
  const panelMode = useLangyStore((s) => s.panelMode);
  const setPanelMode = useLangyStore((s) => s.setPanelMode);
  const panelEffect = useLangyStore((s) => s.panelEffect);
  const setPanelEffect = useLangyStore((s) => s.setPanelEffect);
  const [devMode, setDevMode] = useLangyDevMode();
  const cardGalleryOpen = useLangyStore((s) => s.cardGalleryOpen);
  const toggleCardGallery = useLangyStore((s) => s.toggleCardGallery);
  const layouts: { mode: LangyPanelMode; label: string; icon: LucideIcon }[] = [
    { mode: "floating", label: "Floating", icon: AppWindow },
    { mode: "sidebar", label: "Sidebar", icon: PanelRight },
  ];
  // Interim design-comparison switch for the panel's look — see LangyWave.
  // Applies to both layouts (the fold's motion driver is shared).
  const effects: {
    effect: LangyPanelEffect;
    label: string;
    icon: LucideIcon;
  }[] = [
    { effect: "fold", label: "Fold", icon: Waves },
    { effect: "plain", label: "Plain", icon: Square },
  ];
  return (
    <Menu.Root positioning={{ placement: "bottom-end" }}>
      {/* TriggerAnchor is load-bearing: Tooltip and Menu.Trigger are both `asChild` and would
          clone their `id` onto the same node, breaking Zag's id-based anchor lookup. The span
          gives each clone its own node, as the recents view's row menus already do. */}
      <Tooltip content="More" positioning={{ placement: "bottom" }}>
        <TriggerAnchor>
          <Menu.Trigger asChild>
            <IconButton size="xs" variant="ghost" aria-label="More Langy options" color="fg.muted">
              <MoreHorizontal size={15} />
            </IconButton>
          </Menu.Trigger>
        </TriggerAnchor>
      </Tooltip>
      <Menu.Content minWidth="200px">
        {layouts.map(({ mode, label, icon: Icon }) => (
          <Menu.Item key={mode} value={mode} onClick={() => setPanelMode(mode)}>
            <HStack gap={2.5} width="full">
              <Icon size={14} />
              <Text textStyle="sm" flex={1}>
                {label}
              </Text>
              {panelMode === mode ? (
                <Box color="orange.fg">
                  <Check size={13} />
                </Box>
              ) : null}
            </HStack>
          </Menu.Item>
        ))}
        <Menu.Separator />
        <Menu.ItemGroup title="Panel effect">
          {effects.map(({ effect, label, icon: Icon }) => (
            <Menu.Item
              key={effect}
              value={`effect-${effect}`}
              onClick={() => setPanelEffect(effect)}
            >
              <HStack gap={2.5} width="full">
                <Icon size={14} />
                <Text textStyle="sm" flex={1}>
                  {label}
                </Text>
                {panelEffect === effect ? (
                  <Box color="orange.fg">
                    <Check size={13} />
                  </Box>
                ) : null}
              </HStack>
            </Menu.Item>
          ))}
        </Menu.ItemGroup>
        <Menu.Separator />
        <LangyNotificationsMenuGroup />
        <Menu.Separator />
        <Menu.Item value="dev-mode" onClick={() => setDevMode(!devMode)}>
          <HStack gap={2.5} width="full">
            <Braces size={14} />
            <Text textStyle="sm" flex={1}>
              Developer mode
            </Text>
            {devMode ? (
              <Box color="orange.fg">
                <Check size={13} />
              </Box>
            ) : null}
          </HStack>
        </Menu.Item>
        {/* The inspector had its own button on the header rail, which spent it
            on a surface only a developer opens — and only while already in
            developer mode. It belongs with the other developer affordances. */}
        {devMode ? (
          <Menu.Item value="inspector" onClick={onToggleDevDrawer}>
            <HStack gap={2.5} width="full">
              <PanelLeftOpen size={14} />
              <Text textStyle="sm" flex={1}>
                Inspector
              </Text>
              {devDrawerOpen ? (
                <Box color="orange.fg">
                  <Check size={13} />
                </Box>
              ) : null}
            </HStack>
          </Menu.Item>
        ) : null}
        {/* Offered only once you are ALREADY in developer mode — the gallery is
            a debugging lens, not a feature, and it has no business appearing in
            a normal user's menu. */}
        {devMode ? (
          <Menu.Item value="card-gallery" onClick={toggleCardGallery}>
            <HStack gap={2.5} width="full">
              <LayoutGrid size={14} />
              <Text textStyle="sm" flex={1}>
                Card gallery
              </Text>
              {cardGalleryOpen ? (
                <Box color="orange.fg">
                  <Check size={13} />
                </Box>
              ) : null}
            </HStack>
          </Menu.Item>
        ) : null}
      </Menu.Content>
    </Menu.Root>
  );
}

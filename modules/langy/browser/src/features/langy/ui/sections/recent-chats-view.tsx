import { LoadMore } from "@langwatch/design-system/load-more";
import { Menu } from "@langwatch/design-system/menu";
import {
  Box,
  chakra,
  HStack,
  IconButton,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { Tooltip } from "@langwatch/design-system/tooltip";
import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
} from "@langwatch/langy-contract";
/**
 * Langy's conversation history, as a FULL VIEW inside the panel.
 */
import { nowInstant, readableDate } from "@langwatch/time";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowLeft,
  Check,
  Clock,
  Lock,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type React from "react";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useLangyConversationListQuery } from "../../behavior/data/use-langy-conversation-list-query.ts";
import { useLangyTeamAccess } from "../../behavior/data/use-langy-team-access.ts";
import {
  type RecentChat,
  type RecentChatDay,
  type RecentChatGroup,
  type RecentChatRow,
  recentChatRows,
  recentChatsFrom,
  recentChatsSplit,
} from "../../model/langy-recent-groups.ts";

/** Below this, a search field is more chrome than help. */
const SEARCH_FROM = 7;
const VIRTUALIZE_FROM = 50;
const CHAT_ROW_ESTIMATE = 60;
const HEADING_ROW_ESTIMATE = 28;

/**
 * A render-stable wrapper for a handler prop: the returned function's identity never
 * changes, and calling it reaches the latest handler.
 */
function useStableHandler<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  const ref = useRef(handler);
  useLayoutEffect(() => {
    ref.current = handler;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}

/**
 * The one row being renamed, its draft and its save. Every handler is render-stable, so the
 * memoized rows re-render only when their own edit state changes.
 */
function useChatRename(onRename: (id: string, title: string) => Promise<void>) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const start = useCallback((item: RecentChat) => {
    setEditingId(item.value);
    setDraftTitle(item.untitled ? "" : item.title);
  }, []);
  const cancel = useCallback(() => {
    setEditingId(null);
    setDraftTitle("");
  }, []);
  const save = useStableHandler(async () => {
    if (!editingId || !draftTitle.trim()) return;
    setSavingId(editingId);
    try {
      await onRename(editingId, draftTitle);
      cancel();
    } finally {
      setSavingId(null);
    }
  });
  return { editingId, draftTitle, savingId, setDraftTitle, start, cancel, save };
}

function ChatSearch({
  pad,
  query,
  onQueryChange,
}: {
  pad: string;
  query: string;
  onQueryChange: (query: string) => void;
}) {
  return (
    <Box paddingX={pad} paddingBottom={3}>
      <HStack
        gap={2}
        paddingX={2.5}
        paddingY={1.5}
        borderWidth="1px"
        borderStyle="solid"
        borderColor="border.emphasized"
        borderRadius="lg"
        background="bg.subtle"
      >
        <Box color="fg.subtle" display="grid" placeItems="center">
          <Search size={13} />
        </Box>
        <Input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
          size="xs"
          border="none"
          background="transparent"
          paddingX={0}
          _focus={{ outline: "none", boxShadow: "none" }}
          _focusVisible={{ outline: "none", boxShadow: "none" }}
        />
      </HStack>
    </Box>
  );
}

/**
 * Loaded and empty: a fresh account (calm, expected) or a search with no hits, each in its own
 * words. A FAILED list is owned by the panel's own error card, so it never reaches here.
 */
function NoChats({ pad, searching }: { pad: string; searching: boolean }) {
  return (
    <VStack align="start" gap={0.5} paddingX={pad} paddingY={3}>
      <Text textStyle="xs" color="fg">
        {searching ? "No chats match that search." : "No conversations yet."}
      </Text>
      <Text textStyle="2xs" color="fg.subtle">
        {searching ? "Try a different conversation title." : "Chats with Langy will show up here."}
      </Text>
    </VStack>
  );
}

/** The way to older conversations, and the spinner while they load. */
function OlderChats({
  pad,
  history,
}: {
  pad: string;
  history: ReturnType<typeof useLangyConversationListQuery>;
}) {
  if (history.hasNextPage) {
    return (
      <Box paddingX={pad}>
        <LoadMore
          hasMore
          loading={history.isFetchingNextPage}
          onLoadMore={() => void history.fetchNextPage()}
          label="Load older chats"
          aria-label="Load older conversations"
          appearance="compact"
        />
      </Box>
    );
  }
  if (!history.isFetchingNextPage) return null;
  return (
    <HStack justify="center" paddingY={2} aria-label="Loading older conversations">
      <SkeletonRows rows={1} />
    </HStack>
  );
}

export function RecentChatsView({
  conversations: seededConversations,
  isLoading: seededIsLoading,
  hasError: seededHasError,
  activeConversationId,
  onSelect,
  onDelete,
  onRename,
  onBack,
  compact = false,
}: {
  conversations: LangyConversationListItemDto[];
  isLoading: boolean;
  hasError: boolean;
  /** Marked as current, so you can see where you already are. */
  activeConversationId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>;
  /** Leave the list and return to the conversation. */
  onBack: () => void;
  /** The narrower docked sidebar runs a little denser. */
  compact?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timeout);
  }, [query]);
  // LangyPanel already observes this query for the header title. The blank
  // search therefore shares the exact same React Query cache; only a real
  // search creates a distinct server request.
  const history = useLangyConversationListQuery(debouncedQuery);
  const conversations =
    history.isFetched || history.items.length > 0 ? history.items : seededConversations;
  const isLoading = history.isLoading || (!history.isFetched && seededIsLoading);
  const hasError = seededHasError || history.isError;
  const teamAccess = useLangyTeamAccess();

  // Memoised on the list itself, so a rename keystroke keeps every row's `item` and only the
  // row being renamed re-renders. Day labels are relative to when the list last changed.
  const allChats = useMemo(
    () => recentChatsFrom({ conversations, nowMs: nowInstant().epochMilliseconds }),
    [conversations],
  );
  const split = recentChatsSplit({
    canTeam: teamAccess.canTeam,
    isSettled: teamAccess.isSettled,
    chats: allChats,
  });

  // Rebuilt per keystroke from the CURRENT items — the list arrives async, so a
  // one-shot snapshot would freeze it empty. The server also filters, but
  // filtering locally too keeps the list responsive inside the debounce window.
  const q = query.trim().toLowerCase();
  const chats = useMemo(
    () => (q ? allChats.filter((chat) => chat.searchText.includes(q)) : allChats),
    [allChats, q],
  );
  const rows = useMemo(() => recentChatRows({ chats, split }), [chats, split]);

  const searchable = allChats.length >= SEARCH_FROM || history.hasNextPage || query.length > 0;

  // Every row handler below is render-stable (useCallback on setState only, or
  // useStableHandler around the panel's own inline closures), so the memoized
  // ChatRow only re-renders when ITS row's data or edit state changes.
  const selectChat = useStableHandler(onSelect);
  const deleteChat = useStableHandler(onDelete);
  const rename = useChatRename(onRename);

  const pad = compact ? "14px" : "19px";

  return (
    <VStack
      align="stretch"
      gap={0}
      flex={1}
      minHeight={0}
      // Escape anywhere in the view is the way back — the same reflex the
      // popover trained, kept now that the list is a place rather than an
      // overlay.
      onKeyDown={(event) => {
        if (event.key === "Escape" && !rename.editingId) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <HStack gap={2} paddingX={pad} paddingTop={pad} paddingBottom={2}>
        <Tooltip content="Back to chat" positioning={{ placement: "bottom" }}>
          <IconButton
            size="xs"
            variant="ghost"
            aria-label="Back to chat"
            color="fg.muted"
            onClick={onBack}
          >
            <ArrowLeft size={15} />
          </IconButton>
        </Tooltip>
        <Text textStyle="sm" fontWeight="600" color="fg">
          Recent chats
        </Text>
      </HStack>

      {searchable ? <ChatSearch pad={pad} query={query} onQueryChange={setQuery} /> : null}

      {isLoading ? (
        <HStack paddingX={pad} paddingY={1.5} aria-label="Loading recent conversations">
          <SkeletonRows rows={3} />
        </HStack>
      ) : null}

      {/* While loading the spinner speaks alone — an empty message next to a
          spinner reads as two states at once. Loaded and empty is either a
          fresh account (calm, expected) or a search with no hits; each gets
          its own words. A FAILED list is owned by the panel, which surfaces
          its own dismissable error card above this view. */}
      {!isLoading && !hasError && chats.length === 0 ? (
        <NoChats pad={pad} searching={q.length > 0} />
      ) : null}

      <ChatRows
        rows={rows}
        virtualize={chats.length > VIRTUALIZE_FROM}
        paddingX={pad}
        renderRow={(row, index) => {
          if (row.kind === "group") {
            return <GroupHeading group={row.group} first={index === 0} />;
          }
          if (row.kind === "day") {
            return <DayHeading day={row.day} first={index === 0} afterGroup={row.afterGroup} />;
          }
          const chat = row.chat;
          return (
            <ChatRow
              item={chat}
              showDate={row.showDate}
              isActive={chat.value === activeConversationId}
              onSelect={selectChat}
              onDelete={deleteChat}
              onStartRename={rename.start}
              editing={rename.editingId === chat.value}
              // Only the row being renamed sees the draft; a constant for the
              // rest, so typing a title re-renders one row, not the page.
              draftTitle={rename.editingId === chat.value ? rename.draftTitle : ""}
              saving={rename.savingId === chat.value}
              onDraftTitleChange={rename.setDraftTitle}
              onSaveRename={rename.save}
              onCancelRename={rename.cancel}
            />
          );
        }}
      />

      <OlderChats pad={pad} history={history} />
    </VStack>
  );
}

const GROUP_LABEL: Record<RecentChatGroup, string> = {
  [LANGY_CONVERSATION_VISIBILITY.TEAM]: "Team",
  [LANGY_CONVERSATION_VISIBILITY.PRIVATE]: "Private",
};

/**
 * Team or Private, as icon plus word so it never rests on colour. A real heading, unlike
 * the day labels: a row's own name carries its date but not its group.
 */
function GroupHeading({ group, first }: { group: RecentChatGroup; first: boolean }) {
  const Icon = group === LANGY_CONVERSATION_VISIBILITY.TEAM ? Users : Lock;
  return (
    <HStack
      as="li"
      role="presentation"
      gap={1.5}
      color="fg"
      paddingX={2}
      paddingTop={first ? 1 : 5}
      paddingBottom={0.5}
    >
      <Icon size={12} aria-hidden="true" />
      <Text as="h3" textStyle="xs" fontWeight="600">
        {GROUP_LABEL[group]}
      </Text>
    </HStack>
  );
}

function dayHeadingPaddingTop({ first, afterGroup }: { first: boolean; afterGroup: boolean }) {
  if (afterGroup) return 1.5;
  return first ? 1 : 4;
}

function DayHeading({
  day,
  first,
  afterGroup,
}: {
  day: RecentChatDay;
  first: boolean;
  afterGroup: boolean;
}) {
  return (
    // Presentation only: every row already carries its date in its own
    // accessible name, so screen readers keep an uninterrupted list of items.
    <Text
      aria-hidden="true"
      textStyle="2xs"
      fontWeight="600"
      color="fg.subtle"
      textTransform="uppercase"
      letterSpacing="0.06em"
      paddingX={2}
      paddingTop={dayHeadingPaddingTop({ first, afterGroup })}
      paddingBottom={1.5}
    >
      {day}
    </Text>
  );
}

/**
 * The scrolling body of the list. Headings are rows like any other, so the virtualised
 * path past VIRTUALIZE_FROM chats keeps its group and day headings.
 */
function ChatRows({
  rows,
  virtualize,
  paddingX,
  renderRow,
}: {
  rows: RecentChatRow[];
  virtualize: boolean;
  paddingX: string;
  renderRow: (row: RecentChatRow, index: number) => React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      rows[index]?.kind === "chat" ? CHAT_ROW_ESTIMATE : HEADING_ROW_ESTIMATE,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    enabled: virtualize,
  });
  const virtualItems = virtualizer.getVirtualItems();

  return (
    <Box
      ref={scrollRef}
      as="ul"
      aria-label="Recent chats"
      flex={1}
      minHeight={0}
      overflowY="auto"
      overscrollBehavior="contain"
      paddingX={paddingX}
      paddingBottom={2}
    >
      {virtualize ? (
        <Box height={`${virtualizer.getTotalSize()}px`} position="relative">
          {virtualItems.map((virtualItem) => {
            const row = rows[virtualItem.index];
            if (!row) return null;
            return (
              <Box
                key={virtualItem.key}
                data-index={virtualItem.index}
                ref={virtualizer.measureElement}
                position="absolute"
                top={0}
                left={0}
                width="full"
                transform={`translateY(${virtualItem.start}px)`}
              >
                {renderRow(row, virtualItem.index)}
              </Box>
            );
          })}
        </Box>
      ) : (
        rows.map((row, index) => <Fragment key={row.key}>{renderRow(row, index)}</Fragment>)
      )}
    </Box>
  );
}

function RenameRow({
  draftTitle,
  saving,
  onDraftTitleChange,
  onSaveRename,
  onCancelRename,
}: {
  draftTitle: string;
  saving: boolean;
  onDraftTitleChange: (title: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
}) {
  return (
    <HStack gap={1} flex={1} minWidth={0} paddingX={2} paddingY={1.5}>
      <Input
        size="xs"

        aria-label="Conversation title"
        value={draftTitle}
        onChange={(event) => onDraftTitleChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSaveRename();
          }
          // Stop Escape here: it cancels the rename, it does not leave the
          // view (the container handles that when nothing is being edited).
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancelRename();
          }
        }}
      />
      <IconButton
        size="2xs"
        variant="ghost"
        aria-label="Save title"
        disabled={!draftTitle.trim() || saving}
        onClick={onSaveRename}
      >
        <Check size={13} />
      </IconButton>
      <IconButton size="2xs" variant="ghost" aria-label="Cancel rename" onClick={onCancelRename}>
        <X size={13} />
      </IconButton>
    </HStack>
  );
}

/** A screen reader hears what the icons show: schedule, closed. */
function chatRowLabel(item: RecentChat): string {
  return [
    item.title,
    item.isSchedule ? "schedule" : null,
    item.isClosed ? "closed" : null,
    item.dateLabel,
  ]
    .filter(Boolean)
    .join(", ");
}

function ChatRowMeta({ item, showDate }: { item: RecentChat; showDate: boolean }) {
  if (!item.isClosed && !showDate && item.messageCount === 0) return null;
  return (
    <HStack gap={1.5} color="fg.subtle" minWidth={0}>
      {item.isClosed ? (
        <Text textStyle="2xs" whiteSpace="nowrap">
          Closed
        </Text>
      ) : null}
      {showDate ? (
        <chakra.time
          dateTime={
            item.lastActivityAtMs > 0
              ? readableDate(item.lastActivityAtMs).toISOString()
              : undefined
          }
          textStyle="2xs"
          whiteSpace="nowrap"
        >
          {item.isClosed ? "· " : ""}
          {item.dateLabel}
        </chakra.time>
      ) : null}
      {item.messageCount > 0 ? (
        <Text textStyle="2xs" truncate>
          {showDate || item.isClosed ? "· " : ""}
          {item.messageCount.toLocaleString()} messages
        </Text>
      ) : null}
    </HStack>
  );
}

function chatRowIcon(item: RecentChat) {
  if (item.isClosed) return Lock;
  return item.isSchedule ? Clock : null;
}

function ChatRowTitleButton({
  item,
  isActive,
  showDate,
  onSelect,
}: {
  item: RecentChat;
  isActive: boolean;
  showDate: boolean;
  onSelect: (id: string) => void;
}) {
  const RowIcon = chatRowIcon(item);
  return (
    <chakra.button
      type="button"
      onClick={() => onSelect(item.value)}
      // Named EXPLICITLY: the label is what a screen reader announces and
      // what a test can find the row by. It always carries the date, even
      // when the visible row leaves it to the group header above.
      aria-label={chatRowLabel(item)}
      data-testid="langy-recent-chat"
      flex={1}
      minWidth={0}
      textAlign="left"
      paddingX={2}
      paddingY={1.5}
      borderRadius="md"
      borderWidth={0}
      background="transparent"
      cursor="pointer"
      {...(isActive ? { "aria-current": "true" } : {})}
      _focusVisible={{
        outline: "2px solid",
        outlineColor: "orange.focusRing",
        outlineOffset: "-2px",
      }}
    >
      <VStack align="stretch" gap={0.5} minWidth={0}>
        <HStack gap={1.5} minWidth={0}>
          {RowIcon ? (
            <Box as="span" color="fg.subtle" display="grid" placeItems="center" flexShrink={0}>
              <RowIcon size={12} aria-hidden="true" />
            </Box>
          ) : null}
          {/* Plain truncated text, deliberately NOT AnimatedConversationTitle:
              the letter-by-letter reveal builds two components per character,
              and a page of thirty titles paid ~1,500 component mounts for an
              animation that only means something where a title visibly
              changes — the panel header. */}
          <Box
            as="span"
            display="block"
            minWidth={0}
            textStyle="bodySm"
            fontWeight={isActive ? "600" : undefined}
            color={item.untitled || item.isClosed ? "fg.muted" : "fg"}
            fontStyle={item.untitled ? "italic" : undefined}
            whiteSpace="nowrap"
            overflow="hidden"
            textOverflow="ellipsis"
            title={item.title}
          >
            {item.title}
          </Box>
        </HStack>
        <ChatRowMeta item={item} showDate={showDate} />
      </VStack>
    </chakra.button>
  );
}

function ChatRowMenu({
  item,
  onStartRename,
  onDelete,
}: {
  item: RecentChat;
  onStartRename: (item: RecentChat) => void;
  onDelete: (id: string) => void;
}) {
  return (
    // lazyMount + unmountOnExit: a page of rows must not mount thirty menu
    // subtrees nobody has opened — the content renders on first open.
    <Menu.Root positioning={{ placement: "bottom-end", gutter: 4 }} lazyMount unmountOnExit>
      <Menu.Trigger asChild>
        <IconButton
          className="row-actions"
          size="2xs"
          variant="ghost"
          color="fg.subtle"
          aria-label="Conversation actions"
          opacity={0}
          _focusVisible={{ opacity: 1 }}
          transition="opacity 120ms"
          flexShrink={0}
        >
          <MoreHorizontal size={14} />
        </IconButton>
      </Menu.Trigger>
      <Menu.Content minWidth="152px">
        <Menu.Item value="rename" onClick={() => onStartRename(item)}>
          <Pencil size={14} /> Rename
        </Menu.Item>
        {/* No "Fork chat". The mutation still exists server-side
            (`langy.forkConversation`), but branching a conversation is not
            something the panel offers: it doubled the list with
            near-identical titles nobody could tell apart. */}
        <Menu.Separator />
        <Menu.Item value="delete" color="fg.error" onClick={() => onDelete(item.value)}>
          <Trash2 size={14} /> Delete
        </Menu.Item>
      </Menu.Content>
    </Menu.Root>
  );
}

// Memoized: the list re-renders on every query notify and panel re-render, and
// a page of thirty un-memoized rows (each with its own actions menu) was the
// dominant cost of opening history. All handlers are render-stable (see above),
// so a row only re-renders when its own item, active flag or edit state moves.
const ChatRow = memo(function ChatRow({
  item,
  showDate,
  isActive,
  onSelect,
  onDelete,
  onStartRename,
  editing,
  draftTitle,
  saving,
  onDraftTitleChange,
  onSaveRename,
  onCancelRename,
}: {
  item: RecentChat;
  /** False when a group header above the row already names the day. */
  showDate: boolean;
  isActive: boolean;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onStartRename: (item: RecentChat) => void;
  editing: boolean;
  draftTitle: string;
  saving: boolean;
  onDraftTitleChange: (title: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
}) {
  return (
    // The row is a CONTAINER with two sibling controls, never one button
    // wrapping another: the title opens the conversation, the ⋯ opens the row
    // actions. Nesting them would be invalid markup and would make the actions
    // unreachable by keyboard.
    <HStack
      as="li"
      gap={1}
      width="full"
      align="center"
      borderRadius="md"
      paddingRight={1}
      _hover={{ background: "bg.subtle", "& .row-actions": { opacity: 1 } }}
      css={{ "&:focus-within .row-actions": { opacity: 1 } }}
      {...(isActive ? { background: "bg.subtle" } : {})}
    >
      {editing ? (
        <RenameRow
          draftTitle={draftTitle}
          saving={saving}
          onDraftTitleChange={onDraftTitleChange}
          onSaveRename={onSaveRename}
          onCancelRename={onCancelRename}
        />
      ) : (
        <ChatRowTitleButton
          item={item}
          isActive={isActive}
          showDate={showDate}
          onSelect={onSelect}
        />
      )}
      {/* A closed team chat is no longer the reader's to rename or delete. */}
      {item.isClosed ? null : (
        <ChatRowMenu item={item} onStartRename={onStartRename} onDelete={onDelete} />
      )}
    </HStack>
  );
});

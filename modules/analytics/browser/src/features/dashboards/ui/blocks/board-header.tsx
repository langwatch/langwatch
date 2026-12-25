/**
 * A board's header: title (badged on a From LangWatch board, with its scope on a stored one),
 * what peers lend it and one action, then the description, its data source and the period.
 * Clicking the title renames the board where the reader may, as clicking the description edits it.
 */

import { type BoardHeaderActionProps, BoardHeaderActionToken } from "@langwatch/analytics-client";
import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import { IsolatedErrorBoundary } from "@langwatch/browser-host/isolated-error-boundary";
import { useLentAll } from "@langwatch/browser-host/lent";
import type { DashboardIcon } from "@langwatch/dashboard-contract";
import { Box, Button, Heading, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Sparkles } from "lucide-react";
import { type ReactNode, Suspense, useState } from "react";

import { InlineTextField } from "../elements/inline-text-field.tsx";
import { BoardIconPicker, BoardTitleIcon } from "./board-icon-picker.tsx";

/** The width the title and an editable description ask for before controls may share their line. */
const TEXT_MIN_WIDTH = "200px";

export function BoardHeader({
  name,
  description,
  isFromLangWatch = false,
  scope,
  icon = null,
  onPickIcon,
  onRename,
  onDescribe,
  pointer,
  action,
  project,
  periodControl,
}: {
  name: string;
  description: string;
  /** A live From LangWatch template rather than a stored board. */
  isFromLangWatch?: boolean;
  /** A stored board's scope control, beside the title. */
  scope?: ReactNode;
  /** A stored board's icon; none draws the default glyph where it may be changed. */
  icon?: DashboardIcon | null;
  /** Absent where the reader may not change the icon: it is then shown, not a button. */
  onPickIcon?: (icon: DashboardIcon | null) => void;
  /** Absent where the reader may not rename the board: its title is then plain text. */
  onRename?: (name: string) => void;
  /** Absent where the reader cannot edit the board. */
  onDescribe?: (description: string) => void;
  /** The board as the actions peers lend the header point at it; none on a board not stored yet. */
  pointer?: Omit<BoardHeaderActionProps, "boardName">;
  /** "Add a widget" on a board the reader may edit; null where there is nothing to offer. */
  action: ReactNode;
  /** An Organization board's read-only "Data from <project>": whose data it shows. */
  project?: ReactNode;
  periodControl: ReactNode;
}) {
  return (
    <VStack align="stretch" gap={2} marginBottom={5}>
      {/* Beside less than the title's minimum, the actions drop to a line of their own.
          Wrapping follows the board's width, which a docked Langy panel narrows. */}
      <HStack columnGap={3} rowGap={2} flexWrap="wrap">
        <HStack gap={2.5} flex={`1 1 ${TEXT_MIN_WIDTH}`} minWidth={0}>
          {/* Outside the wrapping box, so a long title never drops below its icon. */}
          {onPickIcon ? (
            <BoardIconPicker icon={icon} onPick={onPickIcon} />
          ) : (
            icon && <BoardTitleIcon icon={icon} />
          )}
          <HStack columnGap={2.5} rowGap={1} flex={1} minWidth={0} flexWrap="wrap">
            <BoardTitle name={name} onRename={onRename} />
            {isFromLangWatch && <FromLangWatchBadge />}
            {scope}
          </HStack>
        </HStack>
        <HStack flexShrink={0} gap={2} maxWidth="full" flexWrap="wrap">
          {pointer && <LentBoardActions boardName={name} {...pointer} />}
          {action}
        </HStack>
      </HStack>
      <HStack columnGap={4} rowGap={2} flexWrap="wrap">
        {/* This box grows, so controls beside it sit right and controls that wrap start left.
            An editable description keeps room to type in, before and while it is edited. */}
        <HStack flex="1 1 auto" minWidth={onDescribe ? `min(${TEXT_MIN_WIDTH}, 100%)` : 0}>
          <BoardDescription description={description} onDescribe={onDescribe} />
        </HStack>
        <HStack columnGap={4} rowGap={2} minWidth={0} flexWrap="wrap">
          {project}
          {periodControl}
        </HStack>
      </HStack>
    </VStack>
  );
}

/**
 * The actions peers lend the header (§10.1); nothing draws without a lender. One that crashes
 * is reported as an exception naming its lender and the board.
 */
function LentBoardActions(props: BoardHeaderActionProps) {
  const actions = useLentAll(BoardHeaderActionToken);
  const analytics = useUiAnalytics();
  const board =
    props.boardKind === "dashboard"
      ? { dashboardId: props.boardId }
      : { templateId: props.boardId };
  return actions.map(({ owner, Component }) => (
    <IsolatedErrorBoundary
      key={owner}
      scope="This action failed to load"
      onError={(error) =>
        analytics.captureException({
          error,
          properties: { surface: "board_header_action", owner, ...board },
        })
      }
    >
      <Suspense fallback={null}>
        <Component {...props} />
      </Suspense>
    </IsolatedErrorBoundary>
  ));
}

function FromLangWatchBadge() {
  return (
    <HStack
      as="span"
      flexShrink={0}
      gap={1}
      borderRadius="full"
      paddingX={2}
      paddingY={0.5}
      background="purple.50"
      color="purple.600"
      textStyle="micro"
      fontWeight="medium"
    >
      <Sparkles size={11} aria-hidden />
      From LangWatch
    </HStack>
  );
}

function BoardTitle({ name, onRename }: { name: string; onRename?: (name: string) => void }) {
  const [editing, setEditing] = useState(false);

  if (onRename && editing) {
    return (
      <InlineTextField
        value={name}
        label="Dashboard name"
        size="sm"
        textStyle="pageTitleCompact"
        maxWidth="lg"
        onCancel={() => setEditing(false)}
        onCommit={(draft) => {
          setEditing(false);
          onRename(draft);
        }}
      />
    );
  }

  if (!onRename) {
    return (
      <Heading as="h1" lineClamp={2} textStyle="pageTitleCompact" title={name}>
        {name}
      </Heading>
    );
  }

  return (
    <Heading as="h1" textStyle="pageTitleCompact" minWidth={0}>
      <Button
        variant="plain"
        height="auto"
        maxWidth="full"
        paddingX={0}
        fontSize="inherit"
        fontWeight="inherit"
        lineHeight="inherit"
        letterSpacing="inherit"
        color="fg"
        cursor="text"
        whiteSpace="normal"
        textAlign="start"
        title="Edit name"
        onClick={() => setEditing(true)}
      >
        <Text as="span" lineClamp={2}>
          {name}
        </Text>
      </Button>
    </Heading>
  );
}

function BoardDescription({
  description,
  onDescribe,
}: {
  description: string;
  onDescribe?: (description: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const text = description || "Add a description";

  if (onDescribe && editing) {
    return (
      <VStack align="stretch" gap={0} flexGrow={1} minWidth={0}>
        {/* The hidden text, padded by the button's border, asks for the width it had and the field
            for none, so opening the field never moves the controls to another line. */}
        <Text
          aria-hidden
          textStyle="bodySm"
          height={0}
          paddingX="1px"
          overflow="hidden"
          visibility="hidden"
        >
          {text}
        </Text>
        <Box contain="inline-size">
          <InlineTextField
            value={description}
            label="Dashboard description"
            placeholder="Describe this dashboard"
            size="xs"
            maxWidth="lg"
            onCancel={() => setEditing(false)}
            onCommit={(draft) => {
              setEditing(false);
              onDescribe(draft);
            }}
          />
        </Box>
      </VStack>
    );
  }

  if (!onDescribe) {
    if (!description) return null;
    return (
      <Text textStyle="bodySm" color="fg.muted" flexGrow={1} minWidth={0} overflowWrap="anywhere">
        {description}
      </Text>
    );
  }

  return (
    <Button
      variant="plain"
      size="sm"
      height="auto"
      paddingX={0}
      flexGrow={1}
      flexShrink={1}
      minWidth={0}
      justifyContent="flex-start"
      whiteSpace="normal"
      textAlign="start"
      overflowWrap="anywhere"
      fontWeight="normal"
      textStyle="bodySm"
      color="fg.muted"
      cursor="text"
      _hover={{ color: "fg" }}
      title="Edit description"
      onClick={() => setEditing(true)}
    >
      {text}
    </Button>
  );
}

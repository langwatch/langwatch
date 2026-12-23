/**
 * "Daily insights" in a board's header, lent through analytics' board-header extension point
 * (§10.1). A personal setting: none yet or off (a quiet switch), or on (one dropdown). The board
 * never asks by itself; a run the system turned off keeps the dropdown.
 */

import type { BoardHeaderActionProps } from "@langwatch/analytics-client";
import { Popover } from "@langwatch/design-system/popover";
import { Box, Button, chakra, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import type { InsightDailyRunSetting, InsightRunSettings } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { ChevronDown, Inbox, MessageCircle, Play, Settings2 } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useBoardDailyInsights } from "../../behavior/use-board-daily-insights.ts";
import { useInsightInbox } from "../../behavior/use-insight-inbox.ts";
import {
  lastRunWords,
  lostRunWords,
  OFF_REASON_WORDS,
  scheduleWords,
} from "../../model/daily-run.ts";
import { useInsightHost } from "../../model/insight-host.ts";
import { DailyInsightsDialog } from "./daily-insights-dialog.tsx";

/** Keyed by board: moving to another board resets the control's dialog state. */
export function BoardDailyInsights(props: BoardHeaderActionProps) {
  return <DailyInsightsControl key={`${props.boardKind}:${props.boardId}`} {...props} />;
}

function DailyInsightsControl({
  boardKind,
  boardId,
  boardPointerId,
  boardName,
  widgetCount,
}: BoardHeaderActionProps) {
  const daily = useBoardDailyInsights({ board: { kind: boardKind, id: boardId, name: boardName } });
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { setting, settings } = daily;
  if (!daily.available || !setting) return null;
  const isOn = setting.state === "on";
  // Turning it on here would promise a run that has nothing to read.
  if (!isOn && (widgetCount ?? 0) === 0) return null;
  // Set only while the system turned it off: the person is owed the reason.
  const turnedOff = setting.offReason === null ? undefined : OFF_REASON_WORDS[setting.offReason];
  // A run on an empty board always ends skipped (board_empty): nothing to offer.
  const canRunRead = (widgetCount ?? 0) > 0;

  return (
    <>
      {isOn || turnedOff !== undefined ? (
        <DailyInsightsDropdown
          insightBoardId={boardPointerId}
          isEmpty={widgetCount === 0}
          settings={settings}
          lastRun={setting.lastRun}
          lostRun={setting.lostRun ?? null}
          runInFlight={setting.runInFlight}
          turnedOff={isOn ? undefined : turnedOff}
          insightsHref={daily.insightsHref}
          isStarting={isOn && daily.isStartingRun}
          onRunNow={isOn && daily.mayRunNow && canRunRead ? daily.runNow : undefined}
          onToggle={isOn ? daily.turnOff : () => daily.turnOn(settings)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenInLangy={daily.openInLangy}
          onOpen={daily.recheckRunGoing}
        />
      ) : (
        <Switch
          size="sm"
          checked={false}
          onCheckedChange={() => daily.turnOn(settings)}
          inputProps={{ "aria-label": "Turn on daily insights" }}
        >
          <Text as="span" textStyle="caption" fontWeight="normal" color="fg.muted">
            Daily insights
          </Text>
        </Switch>
      )}
      {settingsOpen && (
        <DailyInsightsDialog
          boardName={boardName}
          settings={settings}
          ownTimezone={daily.ownTimezone}
          onSubmit={(next) => {
            setSettingsOpen(false);
            daily.save(next);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </>
  );
}

/**
 * The control of a board that is on, or that the system turned off: one button with one short
 * tag, and the rest inside.
 */
function DailyInsightsDropdown({
  insightBoardId,
  isEmpty,
  settings,
  lastRun,
  lostRun,
  runInFlight,
  turnedOff,
  insightsHref,
  isStarting,
  onRunNow,
  onToggle,
  onOpenSettings,
  onOpenInLangy,
  onOpen,
}: {
  /** The board id this board's insights keep. */
  insightBoardId: string;
  /** The board lost its last widget: the run stays on and waits for one. */
  isEmpty: boolean;
  settings: InsightRunSettings;
  lastRun: InsightDailyRunSetting["lastRun"];
  /** A run newer than the last one that never finished: its line takes the last run's place. */
  lostRun: { startedAt: number } | null;
  runInFlight: InsightDailyRunSetting["runInFlight"];
  /** Why the system turned the run off; undefined while it is on. */
  turnedOff: string | undefined;
  insightsHref: string | undefined;
  /** A wait already going, whether or not the board could be run again now. */
  isStarting: boolean;
  /** Undefined where the person may not run the board now, or a run could not read it. */
  onRunNow: (() => void) | undefined;
  /** Turns the run off while it is on, and on again with what was last chosen while it is off. */
  onToggle: () => void;
  onOpenSettings: () => void;
  onOpenInLangy: (conversationId: string) => void;
  onOpen: () => void;
}) {
  const host = useInsightHost();
  const { inbox } = useInsightInbox();
  const [open, setOpen] = useState(false);
  // Read when the dropdown opens, so "today" is the day the reader looks.
  const [now, setNow] = useState(() => nowInstant().epochMilliseconds);
  // The control counts this board's own insights; Insights, where it leads, shows every board's.
  const unread = inbox?.unseen.filter((entry) => entry.board?.id === insightBoardId).length ?? 0;
  const isOn = turnedOff === undefined;
  const news = unread > 0 ? `${unread} new` : "nothing new";
  const status = isEmpty ? "waiting for a widget" : news;
  const label = isOn ? `Daily insights: on, ${status}` : "Daily insights: turned off";
  const leave = (then: () => void) => {
    setOpen(false);
    then();
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={({ open: isOpen }) => {
        if (isOpen) {
          setNow(nowInstant().epochMilliseconds);
          onOpen();
        }
        setOpen(isOpen);
      }}
      positioning={{ placement: "bottom-end" }}
    >
      <Popover.Trigger asChild>
        <Button
          variant="outline"
          aria-label={label}
          title={label}
          height={8}
          paddingX={2.5}
          gap={1.5}
          borderRadius="lg"
          borderColor="border"
          textStyle="caption"
          fontWeight="normal"
          color="fg.muted"
          _hover={{ borderColor: "border.emphasized", color: "fg" }}
        >
          <Box as="span" color="accent.fg">
            <Inbox size={13} aria-hidden />
          </Box>
          Daily insights
          {!isOn && <Tag>turned off</Tag>}
          {isOn && isEmpty && <Tag>waiting</Tag>}
          {isOn && !isEmpty && unread > 0 && <Tag isNews>{unread} new</Tag>}
          <Box as="span" color="fg.subtle">
            <ChevronDown size={12} aria-hidden />
          </Box>
        </Button>
      </Popover.Trigger>
      <Popover.Content width="300px" padding={0}>
        <VStack align="stretch" gap={1.5} paddingX={4} paddingTop={3.5} paddingBottom={3}>
          <HStack justify="space-between" gap={3}>
            <Text textStyle="cardTitle">Daily insights</Text>
            <Switch
              size="sm"
              checked={isOn}
              onCheckedChange={() => leave(onToggle)}
              inputProps={{ "aria-label": `Turn ${isOn ? "off" : "on"} daily insights` }}
            />
          </HStack>
          <Text textStyle="caption" color="fg.muted">
            {turnedOff ?? scheduleWords({ settings, hasWidgets: !isEmpty })}
          </Text>
          {/* A run that filed nothing says so, and why. */}
          <Text textStyle="caption" color="fg.muted">
            {lostRun === null
              ? lastRunWords({ lastRun, now, timezone: settings.timezone })
              : lostRunWords({ lostRun, now, timezone: settings.timezone })}
          </Text>
          {runInFlight !== null && (
            <Text textStyle="caption" color="fg.muted">
              A run is going.
            </Text>
          )}
          {runInFlight === null && isStarting && (
            <Text textStyle="caption" color="fg.muted">
              Starting a run.
            </Text>
          )}
        </VStack>
        <VStack align="stretch" gap={0} borderTopWidth="1px" borderColor="border" padding={1.5}>
          {insightsHref !== undefined && (
            <MenuRow
              icon={<Inbox size={13} aria-hidden />}
              onClick={() => leave(() => host.navigate(insightsHref))}
            >
              Open Insights
            </MenuRow>
          )}
          {runInFlight !== null && (
            <MenuRow
              icon={<MessageCircle size={13} aria-hidden />}
              onClick={() => leave(() => onOpenInLangy(runInFlight.conversationId))}
            >
              Open in Langy
            </MenuRow>
          )}
          {runInFlight === null && onRunNow !== undefined && !isStarting && (
            <MenuRow icon={<Play size={13} aria-hidden />} onClick={() => leave(onRunNow)}>
              Run now
            </MenuRow>
          )}
          {isOn && (
            <MenuRow
              icon={<Settings2 size={13} aria-hidden />}
              onClick={() => leave(onOpenSettings)}
            >
              Settings
            </MenuRow>
          )}
        </VStack>
      </Popover.Content>
    </Popover.Root>
  );
}

/** One short tag, so the control stays narrow: the dropdown says the rest. */
function Tag({ isNews = false, children }: { isNews?: boolean; children: ReactNode }) {
  return (
    <Box
      as="span"
      borderRadius="full"
      paddingX={1.5}
      paddingY="1px"
      textStyle="micro"
      {...(isNews
        ? { fontWeight: "semibold", color: "accent.fg", background: "accent.subtle" }
        : { color: "fg.muted", background: "bg.muted" })}
    >
      {children}
    </Box>
  );
}

function MenuRow({
  icon,
  onClick,
  children,
}: {
  icon: ReactNode;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <chakra.button
      type="button"
      onClick={onClick}
      display="flex"
      alignItems="center"
      gap={2}
      width="full"
      borderRadius="md"
      paddingX={2}
      paddingY={1.5}
      textAlign="left"
      textStyle="bodySm"
      cursor="pointer"
      _hover={{ background: "bg.muted" }}
    >
      <Box as="span" flexShrink={0} color="fg.muted">
        {icon}
      </Box>
      {children}
    </chakra.button>
  );
}

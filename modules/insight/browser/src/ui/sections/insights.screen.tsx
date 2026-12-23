/**
 * The Insights inbox: a few insights, judged good or bad, that drop to Stale once they stop being
 * true and to Archived once marked done. Mine are the person's own, shared only by Copy; Team is
 * the project's, read by every member, with each member's done and postponed their own.
 * @see modules/insight/specs/insight-inbox.feature and insight-team-feed.feature
 */

import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Box,
  Button,
  HStack,
  Skeleton,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import {
  INSIGHT_FOLDERS,
  type InsightEntry,
  type InsightFolder,
  type InsightInbox,
} from "@langwatch/insight-contract";
import { Inbox } from "lucide-react";
import { useState } from "react";

import { AgentActionsMenu } from "../../behavior/lent-peers.tsx";
import { useDailyRunNotices } from "../../behavior/use-daily-run-notices.ts";
import { useInsightActions, useMarkShownSeen } from "../../behavior/use-insight-actions.ts";
import { useInsightInbox } from "../../behavior/use-insight-inbox.ts";
import { useInsightTeamReactions } from "../../behavior/use-insight-team-reactions.ts";
import {
  INSIGHT_AGENT_DOCS_URL,
  insightAgentDirections,
} from "../../model/insight-agent-directions.ts";
import { useInsightHost } from "../../model/insight-host.ts";
import { type InsightFeed, insightFeedOf } from "../../model/insight-team-feed.ts";
import { DailyRunNotices } from "../blocks/daily-run-notices.tsx";
import { type FolderCount, FolderRail } from "../blocks/folder-rail.tsx";
import { InsightFeedSwitch } from "../blocks/insight-feed-switch.tsx";
import { type InsightDensity, InsightRow } from "../blocks/insight-row.tsx";
import { InsightBoardTrail } from "./insight-board-trail.tsx";
import { InsightEvidence } from "./insight-evidence.tsx";
import { InsightFeedCard } from "./insight-feed-card.tsx";

const HINT = "Langy's brief: a few things worth acting on, kept fresh, never a feed.";
const WHO_READS: Record<InsightFeed, string> = {
  mine: "Only you see your insights.",
  team: "Everyone on the project's team sees these insights. Done and postponed stay yours.",
};
const NO_TEAM_INSIGHTS = "No team insights yet. They come from this project's team schedule.";

const EMPTY_FOLDER_COPY: Record<InsightFolder, string> = {
  inbox: "Inbox zero. Langy files only what deserves attention.",
  postponed: "Nothing postponed. Postpone moves an insight here until the day you pick.",
  stale: "Nothing stale. Everything here is either fresh or done.",
  archived: "Nothing archived yet. Mark done moves insights here.",
};

/** Postponed is a folder only while actions are on; an old link to it opens the Inbox. */
function folderOf({
  value,
  actionsOn,
}: {
  value: string | undefined;
  actionsOn: boolean;
}): InsightFolder {
  const folder = INSIGHT_FOLDERS.find((candidate) => candidate === value) ?? "inbox";
  return folder === "postponed" && !actionsOn ? "inbox" : folder;
}

/** Where this LangWatch answers, which is where an outside agent calls it too. */
function apiEndpoint(): string {
  return typeof window === "undefined" ? "" : window.location.origin;
}

export default function InsightsScreen() {
  const host = useInsightHost();
  const notices = useDailyRunNotices();
  const actionsOn = host.isActionsEnabled() === true;
  // The address holds the feed and the folder, so a link here and the back button move both.
  const asked = host.query();
  const folder = folderOf({ value: asked.folder, actionsOn });
  // A team insight is a feed card (ADR-006 decision 5), so the Team feed comes with the cards.
  // A personal project has none, whatever the address asks for.
  const hasTeamFeed = actionsOn && host.project()?.isPersonal !== true;
  const feed: InsightFeed = hasTeamFeed ? insightFeedOf(asked.feed) : "mine";
  const reading = useInsightInbox({ feed });
  // Held by the page, not the folder view, which a feed change or a failed read remounts.
  const shown = reading.error ? undefined : reading.inbox?.[folder];
  useMarkShownSeen({
    projectId: reading.project?.id ?? "",
    insightIds: (shown ?? []).filter(isUnseen).map((entry) => entry.id),
  });
  const [density, setDensity] = useState<InsightDensity>("expanded");

  const address = (next: { feed: InsightFeed; folder: InsightFolder }) =>
    host.setQuery({
      feed: next.feed === "team" ? "team" : undefined,
      folder: next.folder === "inbox" ? undefined : next.folder,
    });
  const selectFolder = (next: InsightFolder) => address({ feed, folder: next });
  const selectFeed = (next: InsightFeed) => address({ feed: next, folder });

  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Insights</PageLayout.Heading>
        <Spacer />
        {actionsOn && reading.project && (
          <AgentActionsMenu
            triggerLabel="For your agent"
            langy={null}
            copy={{
              prompt: insightAgentDirections({
                endpoint: apiEndpoint(),
                projectId: reading.project.id,
              }),
              label: "Copy directions for your agent",
              hint: "Your agent reads your insights over the API or MCP, with your own API key.",
              copiedTitle: "Directions copied. Paste them to your agent.",
            }}
            docs={{
              href: INSIGHT_AGENT_DOCS_URL,
              label: "Read the MCP docs",
              hint: "Connect your agent to the LangWatch MCP server.",
            }}
          />
        )}
        <SegmentedControl
          size="xs"
          aria-label="Density"
          value={density}
          onValueChange={({ value }) => setDensity(value === "summary" ? "summary" : "expanded")}
          items={[
            { value: "expanded", label: "Expanded" },
            { value: "summary", label: "Summaries" },
          ]}
        />
      </PageLayout.Header>
      <PageLayout.Container>
        <VStack align="start" gap={0.5} marginBottom={5}>
          <Text textStyle="bodySm" color="fg.muted">
            {HINT}
          </Text>
          <Text textStyle="caption" color="fg.subtle">
            {WHO_READS[feed]}
          </Text>
        </VStack>
        {/* Over the list and the empty state alike: a run that failed filed nothing to list. */}
        {/* They name the reader's own runs, so the Team feed goes without them. */}
        {feed === "mine" && folder === "inbox" && <DailyRunNotices notices={notices} />}
        {/* Outside the keyed body, so loading, day zero and a feed change never remount it. */}
        {hasTeamFeed && reading.unavailable !== "aggregate" && (
          <InsightFeedSwitch feed={feed} onSelect={selectFeed} />
        )}
        <InboxBody
          key={feed}
          reading={reading}
          feed={feed}
          folder={folder}
          density={density}
          onSelectFolder={selectFolder}
        />
      </PageLayout.Container>
    </>
  );
}

function InboxBody({
  reading,
  feed,
  folder,
  density,
  onSelectFolder,
}: {
  reading: ReturnType<typeof useInsightInbox>;
  feed: InsightFeed;
  folder: InsightFolder;
  density: InsightDensity;
  onSelectFolder: (folder: InsightFolder) => void;
}) {
  const host = useInsightHost();
  // Where Dashboards answers not-found, pointing at a board would dead-end.
  const dashboardsOpen = host.isDashboardsEnabled() === true;
  const actionsOn = host.isActionsEnabled() === true;
  if (reading.error) {
    return (
      <VStack align="start" gap={2} paddingY={6}>
        <Text textStyle="bodySm" color="fg.muted">
          The inbox didn't load.
        </Text>
        <Button size="xs" variant="outline" onClick={reading.retry}>
          Retry
        </Button>
      </VStack>
    );
  }
  if (reading.unavailable === "aggregate") {
    return (
      <NoDataInfoBlock
        title="Insights are not available here"
        description="An aggregate project files no insights; open one of its projects to read them."
        icon={<Inbox size={24} />}
        testId="insights-unavailable"
      />
    );
  }
  if (!reading.inbox || !reading.project) return <InboxSkeleton />;
  const { inbox } = reading;
  const project = reading.project;
  const total =
    inbox.inbox.length + inbox.postponed.length + inbox.stale.length + inbox.archived.length;
  // Day zero is the reader's own; an empty Team feed keeps its folders and names its source.
  if (total === 0 && feed === "mine") {
    return (
      <NoDataInfoBlock
        title="Langy writes your brief here"
        description={
          dashboardsOpen
            ? "Turn on Daily insights on a board and Langy files what it finds here, kept until it stops being true. It is yours alone; copy one to share it."
            : "Langy files what it finds here, kept until it stops being true. It is yours alone; copy one to share it."
        }
        icon={<Inbox size={24} />}
        testId="insights-day-zero"
      >
        {dashboardsOpen ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => host.navigate(`/${project.slug}/dashboards`)}
          >
            Open Dashboards
          </Button>
        ) : null}
      </NoDataInfoBlock>
    );
  }
  return (
    <FolderView
      inbox={inbox}
      projectId={project.id}
      now={reading.now}
      feed={feed}
      folder={folder}
      density={density}
      actionsOn={actionsOn}
      onSelectFolder={onSelectFolder}
    />
  );
}

function FolderView({
  inbox,
  projectId,
  now,
  feed,
  folder,
  density,
  actionsOn,
  onSelectFolder,
}: {
  inbox: InsightInbox;
  projectId: string;
  now: number;
  feed: InsightFeed;
  folder: InsightFolder;
  density: InsightDensity;
  /** `release_insight_actions`: feed cards and the Postponed folder; off, rows as before. */
  actionsOn: boolean;
  onSelectFolder: (folder: InsightFolder) => void;
}) {
  const host = useInsightHost();
  const actions = useInsightActions({ projectId });
  // The dots you came to see stay for this visit, even after the visit marks them seen.
  const [unreadThisVisit] = useState(
    () => new Set([...inbox.inbox, ...inbox.stale].filter(isUnseen).map((entry) => entry.id)),
  );
  const shown = inbox[folder];
  const actedCounts = useInsightTeamReactions({
    projectId,
    insightIds: shown.map((entry) => entry.id),
    enabled: feed === "team",
  });
  const total =
    inbox.inbox.length + inbox.postponed.length + inbox.stale.length + inbox.archived.length;
  const emptyCopy = feed === "team" && total === 0 ? NO_TEAM_INSIGHTS : EMPTY_FOLDER_COPY[folder];

  const counts: Record<InsightFolder, FolderCount> = {
    inbox: { count: inbox.inbox.length, hot: inbox.unseen.length > 0 },
    postponed: { count: inbox.postponed.length, hot: false },
    stale: { count: inbox.stale.length, hot: false },
    archived: { count: inbox.archived.length, hot: false },
  };

  return (
    <HStack align="flex-start" gap={6} width="full">
      <FolderRail
        active={folder}
        counts={counts}
        showPostponed={actionsOn}
        onSelect={onSelectFolder}
      />
      <Box flex={1} minWidth={0}>
        {shown.length === 0 ? (
          <Text paddingX={4} paddingY={14} textAlign="center" textStyle="bodySm" color="fg.subtle">
            {emptyCopy}
          </Text>
        ) : (
          <VStack
            align="stretch"
            gap={0}
            divideY="1px"
            divideColor="border.muted"
            borderYWidth="1px"
            borderColor="border"
            background="bg.panel"
          >
            {shown.map((entry) => {
              const shared = {
                onDone: () => actions.markDone(entry.id),
                onKeep: () => actions.keep(entry.id),
                onRestore: () => actions.restore(entry.id),
                onChat: () =>
                  host.askLangy({ draft: `Follow up on the insight "${entry.title}": ` }),
                onCopy: () => void actions.copy(entry),
                onNotUseful: () =>
                  host.askLangy({ draft: `The insight "${entry.title}" isn't useful because ` }),
              };
              return actionsOn ? (
                <InsightFeedCard
                  key={entry.id}
                  projectId={projectId}
                  entry={entry}
                  folder={folder}
                  density={density}
                  unread={unreadThisVisit.has(entry.id)}
                  now={now}
                  evidence={<InsightEvidence entry={entry} />}
                  actedCount={actedCounts.get(entry.id)}
                  actions={{
                    ...shared,
                    onDismiss: (action) =>
                      actions.dismiss({ insightId: entry.id, actionId: action.id }),
                    onPostpone: (days) => actions.postpone({ insightId: entry.id, days }),
                    onCopyDirections: () =>
                      void actions.copyForAgent({
                        what: "directions",
                        text: insightAgentDirections({
                          endpoint: apiEndpoint(),
                          projectId,
                          insightId: entry.id,
                          audience: entry.audience,
                        }),
                      }),
                    onCopyId: () => void actions.copyForAgent({ what: "id", text: entry.id }),
                  }}
                />
              ) : (
                <InsightRow
                  key={entry.id}
                  entry={entry}
                  folder={folder}
                  density={density}
                  unread={unreadThisVisit.has(entry.id)}
                  now={now}
                  boardTrail={entry.board ? <InsightBoardTrail board={entry.board} /> : void 0}
                  evidence={<InsightEvidence entry={entry} />}
                  actions={shared}
                />
              );
            })}
          </VStack>
        )}
      </Box>
    </HStack>
  );
}

function isUnseen(entry: InsightEntry): boolean {
  return entry.seenAt === null;
}

/** The list's final shape while it loads: the rail and three rows. */
function InboxSkeleton() {
  return (
    <HStack align="flex-start" gap={6} width="full" data-testid="insights-loading">
      <VStack align="stretch" gap={1.5} width="168px" flexShrink={0}>
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} height="26px" borderRadius="lg" />
        ))}
      </VStack>
      <VStack align="stretch" gap={3} flex={1}>
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} height="120px" />
        ))}
      </VStack>
    </HStack>
  );
}

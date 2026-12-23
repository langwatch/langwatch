/**
 * One insight as a feed card, behind `release_insight_actions`: verdict, title, summary, the draft
 * an action would send, Langy's buttons and the fixed Comment / Postpone / Done row; the rest is
 * in the ⋯ menu. A team card is marked, says who acted, and holds posts (`insightCardHolds`).
 * @see modules/insight/specs/insight-feed-card-actions.feature and insight-team-feed.feature
 */

import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import {
  type InsightAction,
  type InsightEntry,
  type InsightFolder,
  insightSnippet,
  type PostponeInsightInput,
} from "@langwatch/insight-contract";
import { type ReactNode, useState } from "react";

import { useInsightCardActions } from "../../behavior/use-insight-card-actions.ts";
import { useInsightDraftEdit } from "../../behavior/use-insight-draft-edit.ts";
import { useInsightHost } from "../../model/insight-host.ts";
import {
  insightHeaderWarning,
  insightWhen,
  TONE_PRESENTATION,
} from "../../model/insight-presentation.ts";
import { insightCardHolds } from "../../model/insight-team-feed.ts";
import { InsightCardActions, InsightCardNoticeLine } from "../blocks/insight-card-actions.tsx";
import { InsightCardControls } from "../blocks/insight-card-controls.tsx";
import { InsightCardMenu, type InsightCardMenuActions } from "../blocks/insight-card-menu.tsx";
import type { InsightDensity } from "../blocks/insight-row.tsx";
import { InsightBody } from "../elements/insight-body.tsx";
import { InsightDraftPreview } from "../elements/insight-draft-preview.tsx";
import { TeamCardLine, TeamMark } from "../elements/team-mark.tsx";
import { ToneBadge } from "../elements/tone-badge.tsx";

/** What a card does that moves it, handed down by the list so it lands after the card leaves. */
export type InsightFeedCardActions = InsightCardMenuActions & {
  onDone: () => void;
  onRestore: () => void;
  /** An action with an empty prompt: done, and nothing is sent. */
  onDismiss: (action: InsightAction) => void;
  onPostpone: (days: PostponeInsightInput["days"]) => void;
};

const WARNING_COLOR = { muted: "fg.subtle", warn: "yellow.fg", ok: "green.fg" } as const;

/** Talking to Langy is what an action and a comment do; reading the insight asks less. */
const LANGY_PERMISSION = "langy:create";

export function InsightFeedCard({
  projectId,
  entry,
  folder,
  density,
  unread,
  now,
  actions,
  evidence,
  actedCount = 0,
}: {
  projectId: string;
  entry: InsightEntry;
  folder: InsightFolder;
  density: InsightDensity;
  unread: boolean;
  now: number;
  actions: InsightFeedCardActions;
  /** The replayed chart under the body, shown with the body. */
  evidence?: ReactNode;
  /** On a team card: how many members pressed or commented on it. */
  actedCount?: number;
}) {
  const [open, setOpen] = useState(false);
  const toggle = density === "summary" ? () => setOpen((current) => !current) : undefined;

  return (
    <Box
      as="article"
      aria-label={entry.title}
      position="relative"
      paddingX={5}
      paddingTop={4}
      paddingBottom={2}
      opacity={folder === "archived" ? 0.65 : 1}
    >
      {unread && (
        <Box
          title="New"
          position="absolute"
          insetY={0}
          left={0}
          width="3px"
          background={TONE_PRESENTATION[entry.tone].color}
        />
      )}

      <VStack align="stretch" gap={0} minWidth={0}>
        <FeedCardHeader entry={entry} folder={folder} now={now} actions={actions} />
        <FeedCardText
          entry={entry}
          expanded={density === "expanded" || open}
          toggle={toggle}
          evidence={evidence}
        />
        <FeedCardFooter
          projectId={projectId}
          entry={entry}
          folder={folder}
          actions={actions}
          actedCount={actedCount}
        />
      </VStack>
    </Box>
  );
}

/** Verdict, topic, the one warning, when, and the ⋯ menu. */
function FeedCardHeader({
  entry,
  folder,
  now,
  actions,
}: {
  entry: InsightEntry;
  folder: InsightFolder;
  now: number;
  actions: InsightFeedCardActions;
}) {
  const warning = insightHeaderWarning({ entry, folder, now });
  return (
    <HStack gap={2}>
      <ToneBadge tone={entry.tone} />
      {entry.topic && (
        <Text
          textStyle="micro"
          fontWeight="semibold"
          letterSpacing="0.14em"
          textTransform="uppercase"
          color="fg.subtle"
        >
          {entry.topic}
        </Text>
      )}
      {entry.audience === "team" && <TeamMark />}
      <HStack marginLeft="auto" gap={2} flexShrink={0}>
        {warning && (
          <Text textStyle="micro" fontWeight="medium" color={WARNING_COLOR[warning.tone]}>
            {warning.text}
          </Text>
        )}
        <Text textStyle="micro" color="fg.subtle">
          {insightWhen({ entry, now })}
        </Text>
        <InsightCardMenu title={entry.title} folder={folder} actions={actions} />
      </HStack>
    </HStack>
  );
}

/** The title, then the body with its evidence, or a two-line snippet that opens it. */
function FeedCardText({
  entry,
  expanded,
  toggle,
  evidence,
}: {
  entry: InsightEntry;
  expanded: boolean;
  toggle: (() => void) | undefined;
  evidence: ReactNode;
}) {
  return (
    <>
      <Text
        as="h3"
        marginTop={1.5}
        textStyle="sectionTitle"
        color="fg"
        cursor={toggle ? "pointer" : undefined}
        onClick={toggle}
      >
        {entry.title}
      </Text>

      {expanded ? (
        <>
          <InsightBody body={entry.body} />
          {evidence}
        </>
      ) : (
        <Text
          marginTop={1.5}
          maxWidth="640px"
          lineClamp={2}
          textStyle="caption"
          color="fg.muted"
          cursor="pointer"
          onClick={toggle}
        >
          {insightSnippet(entry)}
        </Text>
      )}
    </>
  );
}

/** What the card sends: the draft, Langy's buttons, what the last click did, and the fixed row. */
function FeedCardFooter({
  projectId,
  entry,
  folder,
  actions,
  actedCount,
}: {
  projectId: string;
  entry: InsightEntry;
  folder: InsightFolder;
  actions: InsightFeedCardActions;
  actedCount: number;
}) {
  const host = useInsightHost();
  const card = useInsightCardActions({ projectId, insightId: entry.id });
  const draftEdit = useInsightDraftEdit(entry.draft);
  const holds = insightCardHolds({
    audience: entry.audience,
    canTalkToLangy: host.hasPermission(LANGY_PERMISSION),
  });
  const showActions = folder !== "archived" && entry.actions.length > 0;

  const run = (action: InsightAction) =>
    action.prompt === ""
      ? actions.onDismiss(action)
      : card.run({ action, editedDraft: draftEdit.editedDraft });

  return (
    <>
      {entry.draft && (
        <InsightDraftPreview
          draft={entry.draft}
          body={draftEdit.body}
          edit={showActions && holds.send === undefined ? draftEdit : undefined}
        />
      )}
      {showActions && (
        <InsightCardActions
          actions={entry.actions}
          runningActionId={card.runningActionId}
          holds={holds}
          isEditingDraft={draftEdit.editing !== null}
          onRun={run}
        />
      )}
      {card.notice && <InsightCardNoticeLine notice={card.notice} />}
      <InsightCardControls
        folder={folder}
        lead={
          entry.audience === "team" ? (
            <TeamCardLine folder={folder} actedCount={actedCount} />
          ) : undefined
        }
        commentHeldBy={holds.send}
        isCommenting={card.isCommenting}
        onComment={card.comment}
        onPostpone={actions.onPostpone}
        onDone={actions.onDone}
        onRestore={actions.onRestore}
      />
    </>
  );
}

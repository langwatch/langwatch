/**
 * One insight as a feed card, behind `release_insight_actions`: verdict and one warning, title,
 * summary, the draft an action would send (editable before the click), Langy's buttons (first one
 * primary) and the fixed Comment / Postpone / Done row. Everything else sits in the ⋯ menu.
 * @see modules/insight/specs/insight-feed-card-actions.feature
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
import { useInsightHost } from "../../model/insight-host.ts";
import {
  insightHeaderWarning,
  insightWhen,
  TONE_PRESENTATION,
} from "../../model/insight-presentation.ts";
import { InsightCardActions, InsightCardNoticeLine } from "../blocks/insight-card-actions.tsx";
import { InsightCardControls } from "../blocks/insight-card-controls.tsx";
import { InsightCardMenu, type InsightCardMenuActions } from "../blocks/insight-card-menu.tsx";
import type { InsightDensity } from "../blocks/insight-row.tsx";
import { InsightBody } from "../elements/insight-body.tsx";
import { InsightDraftPreview } from "../elements/insight-draft-preview.tsx";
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
}) {
  const host = useInsightHost();
  const card = useInsightCardActions({ projectId, insightId: entry.id });
  const [open, setOpen] = useState(false);
  const expanded = density === "expanded" || open;
  const toggle = density === "summary" ? () => setOpen((current) => !current) : undefined;
  const warning = insightHeaderWarning({ entry, folder, now });
  const canTalkToLangy = host.hasPermission(LANGY_PERMISSION);
  const showActions = folder !== "archived" && entry.actions.length > 0;
  const { draft } = entry;
  // Held against the body it edits: a renewal that replaces the draft drops a stale edit.
  const [edit, setEdit] = useState<{ of: string; body: string } | null>(null);
  const editedDraft = draft !== null && edit?.of === draft.body ? edit.body : undefined;
  const saveEdit = (body: string) =>
    setEdit(draft === null || body === draft.body ? null : { of: draft.body, body });
  const [isEditingDraft, setIsEditingDraft] = useState(false);

  const run = (action: InsightAction) =>
    action.prompt === "" ? actions.onDismiss(action) : card.run({ action, editedDraft });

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

        {draft && (
          <InsightDraftPreview
            draft={draft}
            body={editedDraft ?? draft.body}
            onEdit={showActions && canTalkToLangy ? saveEdit : undefined}
            onEditingChange={setIsEditingDraft}
          />
        )}

        {showActions && (
          <InsightCardActions
            actions={entry.actions}
            runningActionId={card.runningActionId}
            canAct={canTalkToLangy}
            isEditingDraft={draft !== null && isEditingDraft}
            onRun={run}
          />
        )}
        {card.notice && <InsightCardNoticeLine notice={card.notice} />}

        <InsightCardControls
          folder={folder}
          canComment={canTalkToLangy}
          isCommenting={card.isCommenting}
          onComment={card.comment}
          onPostpone={actions.onPostpone}
          onDone={actions.onDone}
          onRestore={actions.onRestore}
        />
      </VStack>
    </Box>
  );
}

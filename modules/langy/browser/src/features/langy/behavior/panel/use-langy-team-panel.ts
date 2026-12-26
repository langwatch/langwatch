import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
  type LangyConversationVisibility,
  type LangyTeamMemberDto,
} from "@langwatch/langy-contract";
import { useEffect, useMemo } from "react";

import { selectDraftVisibility, useLangyStore } from "../../../../behavior/langy.store.ts";
import { useOptionalLangyHost } from "../../../../model/langy-host.ts";
import {
  selectHasQueuedForNewChat,
  selectHasUnsent,
  useLangyMessageQueue,
} from "../../../composer/behavior/langy-message-queue.store.ts";
import type { LangyTranscriptAuthors } from "../../model/logic/langy-message-author.ts";
import {
  langyTeamMarkerOf,
  type LangyTeamMarkerKind,
  openConversationVisibility,
} from "../../model/logic/langy-team-opening.ts";
import { useLangyConversationClosed } from "../data/use-langy-conversation-closed.ts";
import { useLangyTeamAccess } from "../data/use-langy-team-access.ts";

/** Everything team Langy means for the panel, from its one reader of team access. */
export interface LangyTeamPanel {
  /** The server said team conversations are on offer here, so New chat asks which kind. */
  canTeam: boolean;
  /** Team access has answered or failed, so the recents list may decide its Team group. */
  isSettled: boolean;
  /**
   * A new chat's first message waits, so it starts as team or private correctly: team Langy is
   * released here, team access is on its way, and the panel is on a new chat. The one hold rule.
   */
  holdsFirstMessage: boolean;
  /** What the next new conversation asks to be. */
  draftVisibility: LangyConversationVisibility;
  /** The open chat is a team chat the reader lost access to: title only, no messages. */
  isClosed: boolean;
  /** The open chat is not listed and its detail read is out: closed or not is not known yet. */
  isUndecided: boolean;
  /** The open chat is a team chat a teammate started: readable, but only its starter posts (d9). */
  isReadOnly: boolean;
  marker: LangyTeamMarkerKind;
  members: LangyTeamMemberDto[];
  /** Who is reading, so the members list can say "(you)". */
  currentUserId: string | null;
  /** The open chat is a team chat, so each person's message names its author; else null. */
  transcriptAuthors: LangyTranscriptAuthors | null;
}

/** What the panel holds while the open chat's closure is undecided. */
export interface LangyConversationHold {
  /** The composer and the messages read wait: closed or not is not known yet. */
  holdsConversation: boolean;
  /** The conversation whose messages may be read; null while closed or held. */
  messagesConversationId: string | null;
}

/**
 * An unplaced chat waits for its detail read, so a closed one never flashes its composer; one
 * already on screen (this tab started it) carries on. A closed chat's messages are refused, so
 * they are never asked for (ADR-232 d7). Spec: specs/langy/team-conversation.feature
 */
export function langyConversationHold({
  team,
  activeConversationId,
  engineMessageCount,
}: {
  team: Pick<LangyTeamPanel, "isClosed" | "isUndecided">;
  activeConversationId: string | null;
  engineMessageCount: number;
}): LangyConversationHold {
  const holdsConversation = team.isUndecided && engineMessageCount === 0;
  const readsMessages = !team.isClosed && !holdsConversation;
  return {
    holdsConversation,
    messagesConversationId: readsMessages ? activeConversationId : null,
  };
}

/**
 * Words typed or queued in the new chat, or shown there as not sent, count as a choice: the
 * opening rule leaves them be, as its own pick would count as leaving them.
 */
function useHasWordsWaiting(): boolean {
  const hasDraft = useLangyStore((s) => s.draft.trim().length > 0);
  const hasQueued = useLangyMessageQueue(selectHasQueuedForNewChat);
  const hasUnsent = useLangyMessageQueue(selectHasUnsent);
  return hasDraft || hasQueued || hasUnsent;
}

/**
 * Opens on the latest team conversation once per arrival in a scope, browser session or day where
 * team is on offer, and decides the Team marker; nothing team shows before `teamAccess` answers.
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
export function useLangyTeamPanel({
  conversations,
  activeConversationId,
}: {
  conversations: LangyConversationListItemDto[];
  activeConversationId: string | null;
}): LangyTeamPanel {
  const access = useLangyTeamAccess();
  const { canTeam, members, isSettled, isAnswered, isLoading, isReleased, isReleaseLoading } =
    access;
  const currentUser = useOptionalLangyHost()?.currentUser();
  const currentUserId = currentUser?.id ?? null;
  const isOpen = useLangyStore((s) => s.isOpen);
  const awaitingOpeningChoice = useLangyStore((s) => s.awaitingOpeningChoice);
  const resolveOpening = useLangyStore((s) => s.resolveOpening);
  const draftVisibility = useLangyStore((s) => selectDraftVisibility(s, { canTeam }));
  const startedVisibility = useLangyStore((s) =>
    activeConversationId ? (s.startedVisibility[activeConversationId] ?? null) : null,
  );
  const hasWordsWaiting = useHasWordsWaiting();
  const { closure, detailVisibility, isOwn } = useLangyConversationClosed({
    conversationId: activeConversationId,
    conversations,
    isReleased,
  });
  const isClosed = closure === "closed";

  const scopeEpoch = useLangyStore((s) => s.conversationEpoch);

  const latestTeamId = canTeam ? access.latestTeamConversationId : null;
  const pick = hasWordsWaiting ? null : latestTeamId;
  // Only an answer decides: a failed read leaves the rule armed for the retry that succeeds.
  const canDecide = awaitingOpeningChoice && isOpen && isAnswered;
  // The epoch re-arms the decision when a later scope announcement (the layout's, after this
  // panel's) wipes a choice already made with cached reads: every other input looks unchanged.
  useEffect(() => {
    if (canDecide) resolveOpening(pick);
  }, [canDecide, pick, resolveOpening, scopeEpoch]);

  const visibility = openConversationVisibility({
    activeConversationId,
    conversations,
    detailVisibility,
    startedVisibility,
    draftVisibility,
  });
  const transcriptAuthors = useTranscriptAuthors({
    isTeam: visibility === LANGY_CONVERSATION_VISIBILITY.TEAM && !isClosed,
    currentUserId,
    name: currentUser?.name ?? null,
    image: currentUser?.image ?? null,
  });
  return {
    canTeam,
    isSettled,
    holdsFirstMessage:
      (isReleaseLoading || (isReleased && isLoading)) && activeConversationId === null,
    draftVisibility,
    isClosed,
    isUndecided: closure === "undecided",
    isReadOnly: !isClosed && visibility === LANGY_CONVERSATION_VISIBILITY.TEAM && isOwn === false,
    marker: langyTeamMarkerOf({ isClosed, isSettled, visibility }),
    members,
    currentUserId,
    transcriptAuthors,
  };
}

/** One value per reader, so the memoised messages redraw only when the reader changes. */
function useTranscriptAuthors({
  isTeam,
  currentUserId,
  name,
  image,
}: {
  isTeam: boolean;
  currentUserId: string | null;
  name: string | null;
  image: string | null;
}): LangyTranscriptAuthors | null {
  return useMemo(() => {
    if (!isTeam) return null;
    return { self: currentUserId ? { userId: currentUserId, name, image } : null };
  }, [isTeam, currentUserId, name, image]);
}

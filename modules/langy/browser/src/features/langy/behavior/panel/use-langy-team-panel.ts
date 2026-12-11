import type {
  LangyConversationListItemDto,
  LangyConversationVisibility,
  LangyTeamMemberDto,
} from "@langwatch/langy-contract";
import { useEffect } from "react";

import { selectDraftVisibility, useLangyStore } from "../../../../behavior/langy.store.ts";
import { useOptionalLangyHost } from "../../../../model/langy-host.ts";
import { useLangyMessageQueue } from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  langyTeamMarkerOf,
  latestOpenTeamConversation,
  type LangyTeamMarkerKind,
  openConversationVisibility,
} from "../../model/logic/langy-team-opening.ts";
import { useLangyConversationClosed } from "../data/use-langy-conversation-closed.ts";
import { useLangyTeamAccess } from "../data/use-langy-team-access.ts";

/** Everything team Langy means for the panel, from its one reader of team access. */
export interface LangyTeamPanel {
  /** The server said team conversations are on offer here, so New chat asks which kind. */
  canTeam: boolean;
  /** Team access is still on its way: a new chat's first send waits for it. */
  isTeamLoading: boolean;
  /** What the next new conversation asks to be. */
  draftVisibility: LangyConversationVisibility;
  /** The open chat is a team chat the reader lost access to: title only, no messages. */
  isClosed: boolean;
  marker: LangyTeamMarkerKind;
  members: LangyTeamMemberDto[];
  /** Who is reading, so the members list can say "(you)". */
  currentUserId: string | null;
}

/** Words typed or queued in the new chat count as a choice: the opening rule leaves them be. */
function useHasWordsWaiting(): boolean {
  const hasDraft = useLangyStore((s) => s.draft.trim().length > 0);
  const hasQueued = useLangyMessageQueue((s) =>
    s.messages.some(({ conversationId }) => conversationId === null),
  );
  return hasDraft || hasQueued;
}

/**
 * Opens on the latest team conversation once per arrival in a scope or browser session where team
 * is on offer, and decides the Team marker; nothing team shows before `teamAccess` answers.
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
export function useLangyTeamPanel({
  conversations,
  isListSettled,
  activeConversationId,
}: {
  conversations: LangyConversationListItemDto[];
  /** The list has answered for THIS project: fetched, and not another project's placeholder. */
  isListSettled: boolean;
  activeConversationId: string | null;
}): LangyTeamPanel {
  const { canTeam, members, isSettled, isLoading } = useLangyTeamAccess();
  const currentUserId = useOptionalLangyHost()?.currentUser()?.id ?? null;
  const isOpen = useLangyStore((s) => s.isOpen);
  const awaitingOpeningChoice = useLangyStore((s) => s.awaitingOpeningChoice);
  const resolveOpening = useLangyStore((s) => s.resolveOpening);
  const draftVisibility = useLangyStore((s) => selectDraftVisibility(s, { canTeam }));
  const isStartedHere = useLangyStore(
    (s) => !!activeConversationId && s.unconfirmedConversations[activeConversationId] === true,
  );
  const hasWordsWaiting = useHasWordsWaiting();
  const isClosed = useLangyConversationClosed({
    conversationId: activeConversationId,
    conversations,
    canTeam,
  });

  const scopeEpoch = useLangyStore((s) => s.conversationEpoch);

  const latestTeamId = canTeam ? (latestOpenTeamConversation(conversations)?.id ?? null) : null;
  const pick = hasWordsWaiting ? null : latestTeamId;
  const canDecide = awaitingOpeningChoice && isOpen && isSettled && (!canTeam || isListSettled);
  // The epoch re-arms the decision when a later scope announcement (the layout's, after this
  // panel's) wipes a choice already made with cached reads: every other input looks unchanged.
  useEffect(() => {
    if (canDecide) resolveOpening(pick);
  }, [canDecide, pick, resolveOpening, scopeEpoch]);

  const visibility = openConversationVisibility({
    activeConversationId,
    conversations,
    isStartedHere,
    draftVisibility,
  });
  return {
    canTeam,
    isTeamLoading: isLoading,
    draftVisibility,
    isClosed,
    marker: langyTeamMarkerOf({ isClosed, isSettled, visibility }),
    members,
    currentUserId,
  };
}

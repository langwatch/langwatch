import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
  type LangyTeamMemberDto,
} from "@langwatch/langy-contract";
import { useEffect } from "react";

import { selectDraftVisibility, useLangyStore } from "../../../../behavior/langy.store.ts";
import { useOptionalLangyHost } from "../../../../model/langy-host.ts";
import {
  latestOpenTeamConversation,
  openConversationVisibility,
} from "../../model/logic/langy-team-opening.ts";
import { useLangyTeamAccess } from "../data/use-langy-team-access.ts";

/** What the panel draws for team Langy. */
export interface LangyTeamPanel {
  /** The open conversation, or the new chat about to start, is a team one: draw the marker. */
  showTeamMarker: boolean;
  members: LangyTeamMemberDto[];
  /** Who is reading, so the members list can say "(you)". */
  currentUserId: string | null;
}

/**
 * Opens on the latest team conversation once per arrival in a scope where team is on offer, and
 * says whether the open chat wears the Team marker; nothing team shows before `teamAccess` answers.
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
  const { canTeam, members, isSettled } = useLangyTeamAccess();
  const currentUserId = useOptionalLangyHost()?.currentUser()?.id ?? null;
  const isOpen = useLangyStore((s) => s.isOpen);
  const awaitingOpeningChoice = useLangyStore((s) => s.awaitingOpeningChoice);
  const resolveOpening = useLangyStore((s) => s.resolveOpening);
  const draftVisibility = useLangyStore((s) => selectDraftVisibility(s, { canTeam }));
  const isStartedHere = useLangyStore(
    (s) => !!activeConversationId && s.unconfirmedConversations[activeConversationId] === true,
  );

  const scopeEpoch = useLangyStore((s) => s.conversationEpoch);

  const latestTeamId = canTeam ? (latestOpenTeamConversation(conversations)?.id ?? null) : null;
  const canDecide = awaitingOpeningChoice && isOpen && isSettled && (!canTeam || isListSettled);
  // The epoch re-arms the decision when a later scope announcement (the layout's, after this
  // panel's) wipes a choice already made with cached reads: every other input looks unchanged.
  useEffect(() => {
    if (canDecide) resolveOpening(latestTeamId);
  }, [canDecide, latestTeamId, resolveOpening, scopeEpoch]);

  const visibility = openConversationVisibility({
    activeConversationId,
    conversations,
    isStartedHere,
    draftVisibility,
  });
  return {
    showTeamMarker: isSettled && visibility === LANGY_CONVERSATION_VISIBILITY.TEAM,
    members,
    currentUserId,
  };
}

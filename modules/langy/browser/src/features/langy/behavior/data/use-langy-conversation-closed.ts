import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationListItemDto,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";

import { api } from "../../../../behavior/langy-api.ts";
import { selectConversationReadable, useLangyStore } from "../../../../behavior/langy.store.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";

/** Whether the open chat is closed to the reader, or undecided while its detail read is out. */
export type LangyConversationClosure = "open" | "closed" | "undecided";

export interface LangyConversationClosed {
  closure: LangyConversationClosure;
  /** What the detail read says the chat is; null until it answers or when it is not asked. */
  detailVisibility: LangyConversationVisibility | null;
  /** Whether the reader started the open chat; null while neither the list nor detail knows. */
  isOwn: boolean | null;
}

/**
 * Lost team access closes a team chat (ADR-232): the detail read decides, the list row until then.
 * A listed team row, or any chat the list does not hold, is read; an unlisted one is undecided
 * until that read answers or fails. Spec: specs/langy/team-conversation.feature
 */
export function useLangyConversationClosed({
  conversationId,
  conversations,
  isReleased,
}: {
  conversationId: string | null;
  conversations: readonly Pick<
    LangyConversationListItemDto,
    "id" | "access" | "visibility" | "isOwn"
  >[];
  /** Release, not membership: a former member still needs the closed view. */
  isReleased: boolean;
}): LangyConversationClosed {
  const { project } = useOrganizationTeamProject();
  // A chat this tab just started may not be readable yet; it is the reader's own and open.
  const isReadable = useLangyStore((s) => selectConversationReadable(s, conversationId));
  const listed = conversationId ? conversations.find(({ id }) => id === conversationId) : undefined;
  const mayBeClosed = listed ? listed.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM : true;
  const asks = isReleased && !!project?.id && isReadable && mayBeClosed;
  const detail = api.langy.detail.useQuery(
    { projectId: project?.id ?? "", conversationId: conversationId ?? "" },
    { enabled: asks },
  );
  const detailVisibility = detail.data?.visibility ?? null;
  const isOwn = listed?.isOwn ?? detail.data?.isOwn ?? null;
  if (!conversationId || !isReleased) return { closure: "open", detailVisibility: null, isOwn };

  const access = detail.data?.access ?? listed?.access;
  if (access === LANGY_CONVERSATION_ACCESS.CLOSED)
    return { closure: "closed", detailVisibility, isOwn };
  if (asks && !listed && detail.isLoading) return { closure: "undecided", detailVisibility, isOwn };
  return { closure: "open", detailVisibility, isOwn };
}

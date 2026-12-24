import { Sparkles } from "lucide-react";
import { useMemo } from "react";

import { useProjectReach } from "../../../../behavior/home/use-project-reach.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  PANEL_SUGGESTION_COUNT,
  selectLangySuggestions,
} from "../../../../model/langy-home-suggestions.ts";
import type { LangySuggestion } from "../../../../model/langy-suggestions.ts";
import type { useLangyConversationList } from "../data/use-langy-conversation-list.ts";

type ConversationItems = ReturnType<typeof useLangyConversationList>["items"];

/** What the history calls a conversation whose title has not landed yet. */
const UNTITLED = "Untitled chat";

/** How a chat another module started opens: its own words, and the chat open before it. */
export type LangyChatOpeningView = {
  title: string;
  intro: string;
  topic: string;
  suggestions: LangySuggestion[];
  /** The chat that was open, once the history lists it, so the reader can go back to it. */
  earlier: { title: string; onOpen: () => void } | null;
};

/**
 * What the recents list already knows about the open conversation: its generated title (null
 * until the subscriber produces one — nothing pretends to be a title meanwhile) and, while it is
 * being restored, how many messages are coming, so the placeholder holds about the right column.
 */
export function useLangyConversationFacts({
  conversations,
  activeConversationId,
  isRestoring,
}: {
  conversations: ConversationItems;
  activeConversationId: string | null;
  isRestoring: boolean;
}) {
  const active = useMemo(
    () => conversations.find((conversation) => conversation.id === activeConversationId),
    [conversations, activeConversationId],
  );
  const title = typeof active?.title === "string" ? active.title.trim() : "";
  return {
    title: title.length > 0 ? title : null,
    restoringMessageCount: isRestoring ? (active?.messageCount ?? null) : null,
  };
}

/**
 * The empty state's asks, picked from the project's reach — the same selection the home page runs
 * — and empty until the reach is known: an ask that appears and is withdrawn is worse than none.
 */
export function useLangyEmptySuggestions() {
  const reach = useProjectReach();
  const { isLoading, hasTraces, hasEvaluations, hasExperiments } = reach;
  return useMemo(
    () =>
      isLoading
        ? []
        : selectLangySuggestions({
            reach: { hasTraces, hasEvaluations, hasExperiments },
            count: PANEL_SUGGESTION_COUNT,
          }),
    [isLoading, hasTraces, hasEvaluations, hasExperiments],
  );
}

/** The opening of the chat another module started, or null for a chat the reader began. */
export function useLangyChatOpening({
  conversations,
  onOpen,
}: {
  conversations: ConversationItems;
  onOpen: (conversationId: string) => void;
}): LangyChatOpeningView | null {
  const chatStart = useLangyStore((s) => s.chatStart);
  return useMemo(() => {
    if (!chatStart) return null;
    const { title, intro, topic, questions, earlierConversationId } = chatStart;
    const earlier = conversations.find(({ id }) => id === earlierConversationId);
    const earlierTitle = typeof earlier?.title === "string" ? earlier.title.trim() : "";
    return {
      title,
      intro,
      topic,
      suggestions: questions.map((question) => ({
        icon: Sparkles,
        label: question,
        prompt: question,
      })),
      earlier: earlier
        ? { title: earlierTitle || UNTITLED, onOpen: () => onOpen(earlier.id) }
        : null,
    };
  }, [chatStart, conversations, onOpen]);
}

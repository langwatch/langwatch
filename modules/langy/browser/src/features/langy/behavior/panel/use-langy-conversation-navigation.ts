import { showErrorToast } from "@langwatch/browser-host/errors";
import type { LangyConversationVisibility } from "@langwatch/langy-contract";
import { useEffect, useEffectEvent } from "react";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { useLangyConversationCommands } from "../data/use-langy-conversation-commands.ts";
import type { LangyPanelSend } from "./use-langy-panel-send.ts";

/** Sends the command bar's queued "Ask Langy" question once the panel can take it. */
function useQueuedPromptAsk({
  projectId,
  isBusy,
  holdsFirstMessage,
  modelQueriesSettled,
  langyNeedsModel,
  send,
  resetChatEngine,
}: {
  projectId: string | undefined;
  isBusy: boolean;
  holdsFirstMessage: boolean;
  modelQueriesSettled: boolean;
  langyNeedsModel: boolean;
  send: LangyPanelSend;
  resetChatEngine: (options: { clearMessages: boolean }) => void;
}) {
  const pendingPrompt = useLangyStore((s) => s.pendingPrompt);
  const consumePendingPrompt = useLangyStore((s) => s.consumePendingPrompt);

  const askQueuedPrompt = useEffectEvent((prompt: string) => {
    // A follow-up from where the open conversation started goes on in it, messages kept.
    const continues = useLangyStore.getState().pendingPromptContinues;
    consumePendingPrompt();
    if (!continues) resetChatEngine({ clearMessages: true });
    void send(prompt);
  });
  useEffect(() => {
    const waitingOnModel = !modelQueriesSettled || langyNeedsModel;
    if (!pendingPrompt || !projectId || isBusy) return;
    // A page-started chat is private (ADR-232 d10); the hold stays so a ruling for team needs
    // no change here.
    if (waitingOnModel || holdsFirstMessage) return;
    askQueuedPrompt(pendingPrompt);
  }, [pendingPrompt, projectId, isBusy, holdsFirstMessage, modelQueriesSettled, langyNeedsModel]);
}

/**
 * Walking between conversations: New chat, switching, deleting and renaming. Leaving the current
 * conversation resets the CHAT ENGINE and the recovery chain too, not just the store — and a
 * question queued by the command bar's "Ask Langy" starts a fresh one.
 */
export function useLangyConversationNavigation({
  projectId,
  isBusy,
  holdsFirstMessage,
  modelQueriesSettled,
  langyNeedsModel,
  send,
  resetEngine,
  resetRecovery,
  leaveReconnect,
  closeHistory,
}: {
  projectId: string | undefined;
  isBusy: boolean;
  /** `LangyTeamPanel.holdsFirstMessage`: a fresh ask's new chat waits for team access. */
  holdsFirstMessage: boolean;
  /** Both model queries have answered, so whether a model resolves is known. */
  modelQueriesSettled: boolean;
  /** No model resolves: the question waits behind the setup card (sending is refused). */
  langyNeedsModel: boolean;
  send: LangyPanelSend;
  resetEngine: (options: { clearMessages: boolean }) => void;
  resetRecovery: () => void;
  leaveReconnect: () => void;
  closeHistory: () => void;
}) {
  const activeConversationId = useLangyStore((s) => s.activeConversationId);
  const selectConversation = useLangyStore((s) => s.selectConversation);
  const startNewConversation = useLangyStore((s) => s.startNewConversation);
  const setDraftVisibility = useLangyStore((s) => s.setDraftVisibility);
  // `fork` is deliberately not offered: the panel has no way to branch a conversation.
  const { remove: removeConversation, rename: renameConversation } = useLangyConversationCommands();

  const resetChatEngine = ({ clearMessages }: { clearMessages: boolean }) => {
    resetEngine({ clearMessages });
    resetRecovery();
  };

  /**
   * `visibility` is the person's pick in the New chat menu. Without one the new chat takes the
   * default, as every programmatic start does (deleting the open chat, a queued question).
   */
  const newChat = ({ visibility }: { visibility?: LangyConversationVisibility } = {}) => {
    leaveReconnect();
    resetChatEngine({ clearMessages: true });
    startNewConversation();
    // After the reset, which clears any earlier pick: this one belongs to the chat just started.
    if (visibility) setDraftVisibility(visibility);
    // Starting a chat means you want the chat, not the filing cabinet.
    closeHistory();
  };

  useQueuedPromptAsk({
    projectId,
    isBusy,
    holdsFirstMessage,
    modelQueriesSettled,
    langyNeedsModel,
    send,
    resetChatEngine,
  });

  // Messages are replaced by the selected history, so they are not blanked
  // here; picking one IS leaving the list.
  const select = (id: string) => {
    resetChatEngine({ clearMessages: false });
    selectConversation(id);
    closeHistory();
  };

  const remove = async (id: string) => {
    const wasActive = id === activeConversationId;
    try {
      await removeConversation(id);
      if (!wasActive) return;
      resetChatEngine({ clearMessages: true });
      startNewConversation();
    } catch (error) {
      showErrorToast({
        error,
        fallbackTitle: "Couldn't delete the conversation",
        description: "The conversation is still there. Try again in a moment.",
      });
    }
  };

  const rename = async (id: string, title: string) => {
    try {
      await renameConversation(id, title);
    } catch (error) {
      showErrorToast({
        error,
        fallbackTitle: "Couldn't rename the conversation",
        description: "The old name is still in place. Try again in a moment.",
      });
      throw new Error("Failed to rename conversation");
    }
  };

  return { newChat, select, remove, rename };
}

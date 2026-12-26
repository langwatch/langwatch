import { useChat } from "@ai-sdk/react";
import { isHandledByGlobalHandler } from "@langwatch/browser-host/errors";
import { type UiRouter, useRouter } from "@langwatch/browser-host/use-router";
import type { LangyMessageDto } from "@langwatch/langy-contract";
import type { UIMessage } from "ai";
import { useCallback, useEffect, useRef } from "react";

import { api } from "../../../behavior/langy-api.ts";
import { isLangyTranscriptMessage } from "../../transcript/model/langy-transcript.ts";
import { toEngineMessage } from "../model/langy-engine-parts.ts";
import { langyRecordedMessageMetadata } from "../model/logic/langy-message-author.ts";
import type { createLangyChatTransport } from "./logic/langy-chat-transport.ts";
import {
  createdBoardDestination,
  type LangySettledWrite,
  settledWriteOf,
} from "./logic/langy-write-refresh.ts";

/**
 * At most one transcript re-render per window while a turn streams. Unthrottled, every chunk is a
 * synchronous re-render, and a burst of frames (a relay catching up after a drop) nests past
 * React's update limit: it throws inside the stream, and useChat reports the turn as failed.
 */
export const LANGY_STREAM_RENDER_THROTTLE_MS = 50;

/**
 * The panel's chat ENGINE as one owned seam: the `useChat` transport state plus the
 * only two operations that may write to it from outside a live turn — hydrating a
 * stored history into it, and resetting it.
 */
export function useLangyChatEngine({
  transport,
}: {
  transport: ReturnType<typeof createLangyChatTransport>;
}) {
  const {
    messages,
    sendMessage,
    stop,
    status,
    setMessages,
    error,
    regenerate,
    clearError,
    resumeStream,
  } = useChat({
    transport,
    experimental_throttle: LANGY_STREAM_RENDER_THROTTLE_MS,
    onError: (error) => {
      // Global-handled errors (license / lite-member) are owned by their own
      // handler — leave them to it.
      if (isHandledByGlobalHandler(error)) return;
      // Every live turn failure is already surfaced inline — as the recovering
      // line, the GitHub connect card, or a <LangyError> card, which falls
      // back to a generic card even for a non-structured error. A toast would
      // double the same failure on a second surface, so we never raise one
      // here: one calm surface only.
    },
  });

  // Langy can mutate dashboard widgets mid-turn, read via dashboardWidgets.list
  // and graphs.getAll, so invalidate both once on the in-flight -> settled
  // transition (a ref, not state, tracks prior status to avoid re-firing).
  const utils = api.useUtils();
  const previousStatusRef = useRef(status);
  useEffect(() => {
    const wasInFlight =
      previousStatusRef.current === "submitted" || previousStatusRef.current === "streaming";
    const isSettled = status === "ready" || status === "error";
    if (wasInFlight && isSettled) {
      void utils.dashboardWidgets.list.invalidate();
      void utils.graphs.getAll.invalidate();
    }
    previousStatusRef.current = status;
  }, [status, utils]);

  const markCallsSeen = useRefreshAppListsOnWrite({ messages, utils });

  // useChat's setMessages identity is not guaranteed stable across renders.
  // Capture it in a ref so callers' effects key on real state changes (a
  // conversation-id transition) without re-firing every render — which would
  // loop against setMessages and wipe the in-flight turn.
  const setMessagesRef = useRef(setMessages);
  setMessagesRef.current = setMessages;

  const applyHistoryToEngine = useCallback((history: LangyMessageDto[]) => {
    setMessagesRef.current(toEngineHistory(history));
  }, []);

  const loadStoredHistory = useCallback(
    (history: LangyMessageDto[]) => {
      const uiMessages = toEngineHistory(history);
      markCallsSeen(uiMessages);
      setMessagesRef.current(uiMessages);
    },
    [markCallsSeen],
  );

  const retryTurn = useRetryKeepingFailedReply({ messages, regenerate, setMessagesRef });

  // A resume replays the turn from its start, so a partial reply a cut stream left
  // would show twice.
  const resumeTurnStream = useCallback(async () => {
    setMessagesRef.current(dropTrailingReply);
    await resumeStream();
  }, [resumeStream]);

  const resetEngine = useCallback(
    ({ clearMessages }: { clearMessages: boolean }) => {
      void stop();
      clearError();
      if (clearMessages) applyHistoryToEngine([]);
    },
    [stop, clearError, applyHistoryToEngine],
  );

  return {
    messages,
    sendMessage,
    stop,
    status,
    error,
    regenerate,
    /**
     * Re-drive the last turn after it failed, keeping what the failed turn already did (its plan,
     * its tool calls, its partial answer) on screen. The retried turn continues the same agent
     * session, so that work is still the context it runs in.
     */
    retryTurn,
    /**
     * Reattach to the turn the transport's `getResumeTarget` names. The stream replays the
     * turn from its start into a new assistant message, so a partial reply already on screen
     * is dropped first.
     */
    resumeStream: resumeTurnStream,
    /**
     * Put a history read from the record into the engine. Writes in it that this tab has not
     * refreshed yet still refresh: a turn another tab ran, or one a dropped stream never showed.
     */
    applyHistoryToEngine,
    /**
     * Open a stored conversation the user picked. Its writes landed long ago, so they refresh
     * nothing; only calls that settle from here on do.
     */
    loadStoredHistory,
    resetEngine,
    /**
     * Dismiss the engine's error WITHOUT the rest of a reset — the
     * composer-notice's X (a "one turn at a time" wait is cleared, nothing
     * else changes). Full walk-away resets go through `resetEngine`.
     */
    clearError,
  };
}

function dropTrailingReply(messages: UIMessage[]): UIMessage[] {
  return messages.at(-1)?.role === "assistant" ? messages.slice(0, -1) : messages;
}

function toEngineHistory(history: LangyMessageDto[]): UIMessage[] {
  return (
    history
      .filter(isLangyTranscriptMessage)
      // `recorded` marks a message off the durable fold: a card fence still in its
      // TEXT is one the relay decided was not a block (ADR-060 §1). Its `parts`
      // were stored VERBATIM off the stream and re-enter the engine checked. A team
      // conversation's author rides along, for the name above the message.
      .map((m) =>
        toEngineMessage({
          id: m.id,
          role: m.role,
          parts: m.parts,
          metadata: langyRecordedMessageMetadata({ author: m.author }),
        }),
      )
  );
}

/**
 * Refresh what one settled write touched; a board it made opens when the reader is on a
 * dashboards page, so the new board is not missed.
 */
function applySettledWrite({
  write,
  utils,
  router,
}: {
  write: LangySettledWrite;
  utils: ReturnType<typeof api.useUtils>;
  router: UiRouter;
}): void {
  for (const name of write.routers) void utils[name].invalidate();
  if (!write.createdBoard) return;
  const destination = createdBoardDestination({
    board: write.createdBoard,
    pathname: router.pathname,
    origin: globalThis.location?.origin ?? "",
  });
  if (destination && destination !== router.pathname) void router.push(destination);
}

/**
 * Invalidate the app queries a settled Langy write touched, once per tool call, so an open page
 * shows what Langy made without a reload. Answers the call that marks the calls of a conversation
 * the user opens as already refreshed.
 */
function useRefreshAppListsOnWrite({
  messages,
  utils,
}: {
  messages: UIMessage[];
  utils: ReturnType<typeof api.useUtils>;
}): (hydrated: UIMessage[]) => void {
  const refreshedCallsRef = useRef(new Set<string>());
  const router = useRouter();

  useEffect(() => {
    for (const part of messages.flatMap((message) => message.parts)) {
      const write = settledWriteOf(part);
      if (!write || refreshedCallsRef.current.has(write.callId)) continue;
      refreshedCallsRef.current.add(write.callId);
      applySettledWrite({ write, utils, router });
    }
  }, [messages, utils, router]);

  return useCallback((hydrated: UIMessage[]) => {
    for (const part of hydrated.flatMap((message) => message.parts)) {
      const write = settledWriteOf(part);
      if (write) refreshedCallsRef.current.add(write.callId);
    }
  }, []);
}

/**
 * Re-drive the last turn and keep the failed reply on screen. `regenerate` drops the last
 * assistant message, but it reads the conversation before its first await, so the failed reply
 * put back right after it stays, and the retried answer lands as a new message below it.
 */
function useRetryKeepingFailedReply({
  messages,
  regenerate,
  setMessagesRef,
}: {
  messages: UIMessage[];
  regenerate: () => Promise<void>;
  setMessagesRef: { current: (update: (current: UIMessage[]) => UIMessage[]) => void };
}): () => void {
  // The messages as of the last render, read at call time so the callback is not re-created on
  // every streamed token.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  return useCallback(() => {
    const failedReply = replyToKeepOnRetry(messagesRef.current);
    void regenerate();
    if (failedReply) {
      setMessagesRef.current((current) => [...current, failedReply]);
    }
  }, [regenerate, setMessagesRef]);
}

/**
 * The failed turn's reply, when it has something to show. `regenerate` would drop it, and with it
 * the plan card and the tool calls the turn already ran.
 */
function replyToKeepOnRetry(messages: readonly UIMessage[]): UIMessage | null {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || last.parts.length === 0) {
    return null;
  }

  return last;
}

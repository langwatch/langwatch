/**
 * Words queued in a private new chat belong to that chat: leaving it for a team chat must never
 * send them, or offer them for Send now, in the team chat.
 * @vitest-environment jsdom
 * @see modules/langy/specs/langy-queue-while-busy.feature
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { useLangyComposerImages } from "../../../composer/behavior/langy-composer-images.store.ts";
import { useLangyMessageQueue } from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  RecordingAnalyticsProvider,
  RecordingUiAnalytics,
} from "../../__tests__/recording-analytics.test-helpers.tsx";
import {
  type LangyUnsentMessage,
  useLangyDraftRestore,
  useLangyPanelSend,
} from "../panel/use-langy-panel-send.ts";
import { useLangyQueuedFollowUp } from "../panel/use-langy-queued-follow-up.ts";

const PRIVATE_WORDS = "my private notes on the salary sheet";

interface Turn {
  isBusy: boolean;
}

type Sent = { text: string; visibility: string | null; conversationId: string | null };

function renderPanel() {
  const sent: Sent[] = [];
  // Records which chat the panel is on when a send leaves: the wire takes its kind from there.
  const sendMessage = vi.fn(async (message: { parts: { type: string; text?: string }[] }) => {
    const { draftVisibility, activeConversationId } = useLangyStore.getState();
    sent.push({
      text: message.parts[0]?.text ?? "",
      visibility: draftVisibility,
      conversationId: activeConversationId,
    });
  });
  const hook = renderHook(
    ({ isBusy }: Turn) => {
      const lastSentRef = { current: null as LangyUnsentMessage | null };
      const restoreDraftOnFailure = useLangyDraftRestore({ lastSentRef });
      const send = useLangyPanelSend({
        projectId: "proj_1",
        isBusy,
        holdsFirstMessage: false,
        latestAssistantMessageId: void 0,
        lastSentRef,
        resetRecovery: vi.fn(),
        sendMessage,
        restoreDraftOnFailure,
      });
      const queue = useLangyQueuedFollowUp({
        projectId: "proj_1",
        isBusy,
        holdsFirstMessage: false,
        failed: false,
        recovering: false,
        send,
      });
      return { send, queue };
    },
    {
      initialProps: { isBusy: true },
      wrapper: ({ children }) => (
        <RecordingAnalyticsProvider analytics={new RecordingUiAnalytics()}>
          {children}
        </RecordingAnalyticsProvider>
      ),
    },
  );
  /** The engine was reset by leaving the chat: useChat's stop ended the first send. */
  const engineStopped = async () => {
    await act(async () => hook.rerender({ isBusy: false }));
  };
  return { hook, sent, engineStopped };
}

const sentInTeamChat = (sent: Sent[]) =>
  sent.filter((one) => one.visibility === "team" && one.text.includes(PRIVATE_WORDS));

beforeEach(() => {
  // A private new chat whose first message is still waiting for its ids.
  useLangyStore.setState({
    draft: "",
    turnPhase: "active",
    activeConversationId: null,
    historyLoadConversationId: null,
    draftVisibility: "private",
    awaitingFirstSend: null,
  });
  useLangyComposerImages.setState({ images: [], lastSent: [] });
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [] });
});

afterEach(() => {
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [] });
  useLangyStore.setState({ turnPhase: "idle", draft: "", draftVisibility: null });
});

describe("given words wait in a private new chat behind its first message", () => {
  describe("when the person starts a new team chat from the New chat menu", () => {
    /** @scenario "A new chat's queued words never go into the next new chat" */
    it("never sends the private chat's queued words as the team chat's first message", async () => {
      const { hook, sent, engineStopped } = renderPanel();
      await act(() => hook.result.current.send(PRIVATE_WORDS, { askedFrom: "composer" }));
      expect(sent).toEqual([]);

      // useLangyConversationNavigation.newChat: engine reset, new chat, then the team pick.
      act(() => {
        useLangyStore.getState().startNewConversation();
        useLangyStore.getState().setDraftVisibility("team");
      });
      await engineStopped();

      expect(sentInTeamChat(sent)).toEqual([]);
    });
  });

  describe("when the person opens a team conversation, then starts a new team chat and sends", () => {
    /** @scenario "A new chat's queued words never go into a conversation picked from Recent chats" */
    it("sends only the words typed in the team chat, none of the private chat's", async () => {
      const { hook, sent, engineStopped } = renderPanel();
      await act(() => hook.result.current.send(PRIVATE_WORDS, { askedFrom: "composer" }));

      // useLangyConversationNavigation.select: engine reset, then the pick from Recent chats.
      act(() => useLangyStore.getState().selectConversation("conv-team"));
      await engineStopped();
      act(() => {
        useLangyStore.getState().startNewConversation();
        useLangyStore.getState().setDraftVisibility("team");
      });
      await engineStopped();

      await act(() => hook.result.current.send("hello team", { askedFrom: "composer" }));

      expect(sent.map((one) => one.text)).toEqual(["hello team"]);
      expect(sentInTeamChat(sent)).toEqual([]);
    });
  });
});

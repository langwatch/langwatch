/**
 * Words queued behind a new chat's first message, when that first message is stopped or fails:
 * shown back with a not-sent notice in the chat they came from only, and dropped once it is left.
 * @vitest-environment jsdom
 * @see modules/langy/specs/langy-queue-while-busy.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { UIMessage } from "ai";
import { useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import { useLangyComposerImages } from "../../../../composer/behavior/langy-composer-images.store.ts";
import { useLangyMessageQueue } from "../../../../composer/behavior/langy-message-queue.store.ts";
import {
  RecordingAnalyticsProvider,
  RecordingUiAnalytics,
} from "../../../__tests__/recording-analytics.test-helpers.tsx";
import {
  type LangyPanelSend,
  type LangyUnsentMessage,
  useLangyDraftRestore,
  useLangyPanelSend,
} from "../../../behavior/panel/use-langy-panel-send.ts";
import {
  holdQueueForStop,
  useLangyQueuedFollowUp,
} from "../../../behavior/panel/use-langy-queued-follow-up.ts";
import { LangyQueuedMessages } from "../panel/langy-queued-messages.tsx";

const FIRST = "which evaluators flag the most traces?";
const QUEUED = "and break it down by model please";

/** What useChat tells the panel: a turn on the wire, and whether it ended in an error. */
interface Engine {
  isBusy: boolean;
  failed: boolean;
}

type SendMessage = (message: Pick<UIMessage, "role" | "parts">) => Promise<void>;

/** The panel's send, failure and queue wiring (langy-panel.tsx), around useChat's seams. */
function Panel({
  isBusy,
  failed,
  sendMessage,
  handle,
}: Engine & { sendMessage: SendMessage; handle: { send: LangyPanelSend | null } }) {
  const lastSentRef = useRef<LangyUnsentMessage | null>(null);
  const restoreDraftOnFailure = useLangyDraftRestore({ lastSentRef });
  // use-langy-turn-failure.ts: a turn error gives the failed send's words back.
  useEffect(() => {
    if (failed) restoreDraftOnFailure();
  }, [failed, restoreDraftOnFailure]);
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
    failed,
    recovering: false,
    send,
  });
  handle.send = send;
  return (
    <LangyQueuedMessages
      paused={queue.paused}
      canSendNow={queue.canSendNow}
      onSendNow={queue.sendNow}
    />
  );
}

function renderPanel() {
  const sent: string[] = [];
  let finishSend: () => void = () => undefined;
  // useChat's sendMessage settles when the stream ends; a failure goes to `error`, not a throw.
  const sendMessage = vi.fn<SendMessage>((message) => {
    const part = message.parts[0];
    sent.push(part?.type === "text" ? part.text : "");
    return new Promise<void>((resolve) => {
      finishSend = resolve;
    });
  });
  const handle: { send: LangyPanelSend | null } = { send: null };
  const analytics = new RecordingUiAnalytics();
  const ui = (engine: Engine) => (
    <DesignSystemProvider forcedTheme="light">
      <RecordingAnalyticsProvider analytics={analytics}>
        <Panel {...engine} sendMessage={sendMessage} handle={handle} />
      </RecordingAnalyticsProvider>
    </DesignSystemProvider>
  );
  const view = render(ui({ isBusy: false, failed: false }));
  return {
    sent,
    engineIs: async (engine: Engine) => act(async () => view.rerender(ui(engine))),
    type: async (text: string) =>
      act(async () => void handle.send?.(text, { askedFrom: "composer" })),
    finishFirstSend: () => finishSend(),
  };
}

/** The first message is on its way in a new chat, and the person queued more words behind it. */
async function queueBehindFirstSend() {
  const panel = renderPanel();
  await panel.type(FIRST);
  await panel.engineIs({ isBusy: true, failed: false });
  await panel.type(QUEUED);
  return panel;
}

/** Where the queued words ended up, as the person would find them. */
function fateOfQueued(sent: readonly string[]) {
  if (sent.some((text) => text.includes(QUEUED))) return "sent";
  if (useLangyStore.getState().draft.includes(QUEUED)) return "in the composer";
  const shown = screen.queryByText(QUEUED) !== null;
  const notSentNotice = screen.queryByText(/(wasn't|weren't) sent/) !== null;
  if (shown && notSentNotice) return "queued with a not-sent notice";
  if (shown) return "queued with no notice";
  return "lost";
}

const NOT_LOST = ["sent", "in the composer", "queued with a not-sent notice"];

beforeEach(() => {
  useLangyStore.setState({
    // Queued words count as shown only while the panel is open, as when the person types.
    isOpen: true,
    draft: "",
    turnPhase: "idle",
    activeTurnId: null,
    stopPending: false,
    activeConversationId: null,
    historyLoadConversationId: null,
  });
  useLangyComposerImages.setState({ images: [], lastSent: [] });
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [], unsent: [] });
});

afterEach(() => {
  cleanup();
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [], unsent: [] });
  useLangyStore.setState({
    turnPhase: "idle",
    draft: "",
    activeConversationId: null,
    awaitingFirstSend: null,
  });
});

/** Every queued word the store still holds, in any chat or set aside with a first send. */
function keptQueued(): string[] {
  const { messages, behindLeftFirstSend } = useLangyMessageQueue.getState();
  return [...messages, ...behindLeftFirstSend].map(({ text }) => text);
}

describe("given a new chat's first message is still sending and the person queued words behind it", () => {
  describe("when the person presses Stop", () => {
    /** @scenario "Stopping keeps the queued messages" */
    it("sends the queued words or shows them back with a not-sent notice", async () => {
      const panel = await queueBehindFirstSend();
      expect(screen.getByText(QUEUED)).toBeTruthy();

      // langy-panel.tsx, then use-langy-panel-stop.ts: no turn id yet, the stop waits.
      act(() => {
        holdQueueForStop();
        useLangyStore.getState().requestStop({ dispatched: false });
      });
      // The server names the chat, the kept stop goes out, and the stopped terminal settles it.
      await act(async () => {
        useLangyStore.getState().beginTurn({ conversationId: "conv-new", turnId: "turn-1" });
        useLangyStore.getState().stopDispatched();
        useLangyStore.getState().settleTurn("turn-1");
        panel.finishFirstSend();
      });
      await panel.engineIs({ isBusy: false, failed: false });

      expect(NOT_LOST).toContain(fateOfQueued(panel.sent));
    });
  });

  describe("when the first message fails before the chat is named", () => {
    /** @scenario "A turn that fails keeps the queued messages" */
    it("sends the queued words or shows them back with a not-sent notice", async () => {
      const panel = await queueBehindFirstSend();

      await act(async () => panel.finishFirstSend());
      await panel.engineIs({ isBusy: false, failed: true });

      expect(NOT_LOST).toContain(fateOfQueued(panel.sent));
    });
  });

  describe("when the first message fails, then the person opens another chat and starts a new one", () => {
    /** @scenario "A queued message waits for its own conversation" */
    it("never shows the queued words in either chat, nor sends them there", async () => {
      const panel = await queueBehindFirstSend();
      await act(async () => panel.finishFirstSend());
      await panel.engineIs({ isBusy: false, failed: true });

      // use-langy-conversation-navigation.ts: engine reset, then the pick from Recent chats.
      await panel.engineIs({ isBusy: false, failed: false });
      act(() => useLangyStore.getState().selectConversation("conv-other"));
      const inOtherChat = {
        inComposer: useLangyStore.getState().draft.includes(QUEUED),
        inThread: screen.queryByText(QUEUED) !== null,
      };

      // use-langy-conversation-navigation.ts: engine reset, then a blank new chat.
      act(() => useLangyStore.getState().startNewConversation());
      const inNextNewChat = {
        inComposer: useLangyStore.getState().draft.includes(QUEUED),
        inThread: screen.queryByText(QUEUED) !== null,
      };

      expect({ inOtherChat, inNextNewChat }).toEqual({
        inOtherChat: { inComposer: false, inThread: false },
        inNextNewChat: { inComposer: false, inThread: false },
      });
      expect(panel.sent).toEqual([FIRST]);
    });
  });

  describe("when the first message fails, then the person starts a new chat", () => {
    /** @scenario "Words queued behind a failed first send go once its new chat is left" */
    it("shows the words as not sent, with copy, in that chat, then nowhere and kept nowhere", async () => {
      const panel = await queueBehindFirstSend();
      await act(async () => panel.finishFirstSend());
      await panel.engineIs({ isBusy: false, failed: true });

      expect(useLangyStore.getState().draft).toBe(FIRST);
      expect(screen.getByText(QUEUED)).toBeTruthy();
      expect(screen.getByText(/this wasn't sent/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Copy the queued message" })).toBeTruthy();

      // use-langy-conversation-navigation.ts: engine reset, then a blank new chat.
      await panel.engineIs({ isBusy: false, failed: false });
      act(() => useLangyStore.getState().startNewConversation());

      expect(screen.queryByText(QUEUED)).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy the queued message" })).toBeNull();
      expect(keptQueued()).toEqual([]);
      expect(panel.sent).toEqual([FIRST]);
    });
  });
});

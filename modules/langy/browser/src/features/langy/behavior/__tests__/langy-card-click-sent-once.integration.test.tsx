/**
 * A card answer whose send has no turn yet: once it gets its turn, the click is never given back
 * or sent again, after another chat was opened or Stop pressed (langy-queue-while-busy.feature).
 * @vitest-environment jsdom
 */
import type { LangyDerivedChoicesCard } from "@langwatch/langy-contract";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ChatTransport, UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import type { LangyQuestionWait } from "../../../../model/langy-local-waits.ts";
import {
  isQueueHeld,
  useLangyMessageQueue,
} from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  RecordingAnalyticsProvider,
  RecordingUiAnalytics,
} from "../../__tests__/recording-analytics.test-helpers.tsx";
import { useLangyChoiceAnswer } from "../panel/use-langy-local-waits.ts";
import { useLangyDraftRestore, useLangyPanelSend } from "../panel/use-langy-panel-send.ts";
import { langyTurnContext, useLangyPanelTransport } from "../panel/use-langy-panel-transport.ts";

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: true, isLoading: false }),
}));

vi.mock("../../../../behavior/langy-api.ts", () => {
  const utils = {
    client: {
      langy: {
        continueConversation: { mutate: (input: TurnInput) => serve(input) },
        onTurnStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
      },
    },
    langy: { messages: { invalidate: () => Promise.resolve() } },
  };
  return {
    api: {
      useUtils: () => utils,
      langy: {
        answerQuestion: { useMutation: () => ({ mutateAsync: () => Promise.resolve() }) },
      },
    },
  };
});

type TurnInput = { conversationId?: string; messages?: unknown[] };

const PROJECT = "proj_1";
const CHAT_A = "conv-a";
const CHAT_B = "conv-b";
const FOLLOW_UP = "and what about production?";

/** A card no tool call waits on, so its answer goes as the next message. */
const CARD: LangyDerivedChoicesCard = {
  kind: "choices",
  blockId: "agent-choice",
  question: "Which agent should this scenario run against?",
  options: [
    { id: "staging", label: "Staging agent" },
    { id: "prod", label: "Production agent" },
  ],
};
const STAGING = { card: CARD, selection: { blockId: CARD.blockId, optionIds: ["staging"] } };

/** The fake server: every turn request is logged; one can be held until its ids are released. */
const server = {
  log: [] as TurnInput[],
  hold: null as Promise<void> | null,
  turnSeq: 0,
};

async function serve(input: TurnInput) {
  server.log.push(input);
  const hold = server.hold;
  server.hold = null;
  if (hold) await hold;
  return { conversationId: String(input.conversationId), turnId: `turn-${++server.turnSeq}` };
}

/** Holds the next turn request's ids until the returned release runs, as a cold server does. */
function holdNextSend(): () => void {
  let release!: () => void;
  server.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

/** The held ids land: every promise step they take has run before the next task. */
async function idsLand(release: () => void) {
  await act(async () => {
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const requestsCarrying = (text: string) =>
  server.log.filter(({ messages }) => JSON.stringify(messages ?? []).includes(text));
const queuedIn = (conversationId: string) =>
  useLangyMessageQueue
    .getState()
    .messages.filter((each) => each.conversationId === conversationId)
    .map(({ text }) => text);
const queueHeldFor = (conversationId: string) =>
  isQueueHeld({ held: useLangyMessageQueue.getState().held, conversationId });

/** The send useChat holds: a stop aborts it and nothing else. */
const sendAbort = { current: null as AbortController | null };
let messageSeq = 0;

/** useChat's send, forwarded to the panel's real transport; a stop ends it quietly. */
async function sendThroughTransport({
  transport,
  message,
}: {
  transport: ChatTransport<UIMessage>;
  message: Pick<UIMessage, "role" | "parts">;
}) {
  const sent: UIMessage = { id: `message-${++messageSeq}`, role: "user", parts: message.parts };
  const controller = new AbortController();
  sendAbort.current = controller;
  try {
    await transport.sendMessages({
      trigger: "submit-message",
      chatId: "chat-1",
      messageId: undefined,
      abortSignal: controller.signal,
      messages: [sent],
    });
  } catch (error) {
    if ((error as Error).name !== "AbortError") throw error;
  }
}

/** The panel's transport, send and card answer, wired as the panel wires them. */
function renderPanel() {
  const analytics = new RecordingUiAnalytics();
  return renderHook(
    () => {
      const { transport, refs } = useLangyPanelTransport({
        projectId: PROJECT,
        organizationId: "org-1",
      });
      const conversationId = useLangyStore((s) => s.activeConversationId);
      refs.turnContextRef.current = langyTurnContext({
        projectId: PROJECT,
        conversationId,
        pendingConversationId: null,
        modelOverride: "",
        chips: [],
      });
      const send = useLangyPanelSend({
        projectId: PROJECT,
        isBusy: false,
        holdsFirstMessage: false,
        latestAssistantMessageId: undefined,
        lastSentRef: refs.lastSentRef,
        resetRecovery: () => undefined,
        sendMessage: (message) => sendThroughTransport({ transport, message }),
        restoreDraftOnFailure: useLangyDraftRestore({ lastSentRef: refs.lastSentRef }),
      });
      const answer = useLangyChoiceAnswer({
        projectId: PROJECT,
        isBusy: false,
        questionWaits: new Map<string, LangyQuestionWait>(),
        send,
      });
      return { answer, send };
    },
    {
      wrapper: ({ children }) => (
        <RecordingAnalyticsProvider analytics={analytics}>{children}</RecordingAnalyticsProvider>
      ),
    },
  );
}

beforeEach(() => {
  server.log = [];
  server.hold = null;
  sendAbort.current = null;
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [], unsent: [] });
  useLangyStore.setState({
    draft: "",
    activeConversationScope: null,
    awaitingFirstSend: null,
    pageChatFirstSendId: null,
  });
  useLangyStore.getState().selectConversation(CHAT_A);
});

afterEach(() => {
  cleanup();
});

describe("given I clicked a card answer in a chat and its send has no turn yet", () => {
  describe("when I open another chat before the turn starts, and the send then gets its turn", () => {
    /** @scenario "A click sent before another conversation opens is not given back once its turn starts" */
    it("leaves the click out of the first chat's queue when I send in the other chat, and sends it once", async () => {
      const { result } = renderPanel();
      const releaseIds = holdNextSend();
      await act(async () => result.current.answer(STAGING));
      expect(requestsCarrying(CARD.blockId)).toHaveLength(1);

      act(() => useLangyStore.getState().selectConversation(CHAT_B));
      await idsLand(releaseIds);
      await act(async () => {
        await result.current.send(FOLLOW_UP, { askedFrom: "composer" });
      });

      expect(requestsCarrying(FOLLOW_UP)).toEqual([
        expect.objectContaining({ conversationId: CHAT_B }),
      ]);
      expect(queuedIn(CHAT_A)).toEqual([]);
      expect(queueHeldFor(CHAT_A)).toBe(false);
      expect(requestsCarrying(CARD.blockId)).toHaveLength(1);
    });
  });

  describe("when I press Stop before the turn starts, and the send then gets its turn", () => {
    /** @scenario "A click whose send was stopped before its turn started is not sent again" */
    it("sends my next message in the same chat without the click", async () => {
      const { result } = renderPanel();
      const releaseIds = holdNextSend();
      await act(async () => result.current.answer(STAGING));
      expect(requestsCarrying(CARD.blockId)).toHaveLength(1);

      // useChat's stop ends this tab's wait for the ids; the server still starts the turn.
      act(() => sendAbort.current?.abort());
      await idsLand(releaseIds);
      // The stopped turn has ended, so the next message starts a turn of its own.
      act(() => useLangyStore.setState({ turnPhase: "idle" }));
      await act(async () => {
        await result.current.send(FOLLOW_UP, { askedFrom: "composer" });
      });

      expect(requestsCarrying(FOLLOW_UP)).toEqual([
        expect.objectContaining({ conversationId: CHAT_A }),
      ]);
      expect(requestsCarrying(CARD.blockId)).toHaveLength(1);
      expect(queuedIn(CHAT_A)).toEqual([]);
    });
  });
});

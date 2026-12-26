/**
 * Clicking a choices card while a turn runs, wired to the panel's own send and queue: what the
 * click records at once, and the one follow-up turn it starts when the turn ends.
 * @vitest-environment jsdom
 * @see specs/langy/langy-delete-confirmation.feature
 */
import type { LangyDerivedChoicesCard } from "@langwatch/langy-contract";
import { act, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import type { LangyQuestionWait } from "../../../../model/langy-local-waits.ts";
import { useLangyMessageQueue } from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  RecordingAnalyticsProvider,
  RecordingUiAnalytics,
} from "../../__tests__/recording-analytics.test-helpers.tsx";
import { useLangyChoiceAnswer } from "../panel/use-langy-local-waits.ts";
import {
  type LangyUnsentMessage,
  useLangyDraftRestore,
  useLangyPanelSend,
} from "../panel/use-langy-panel-send.ts";
import { holdQueueForStop, useLangyQueuedFollowUp } from "../panel/use-langy-queued-follow-up.ts";

const requests: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
const answerQuestion = vi.fn(
  (_input: unknown) =>
    new Promise<void>((resolve, reject) => {
      requests.push({ resolve, reject });
    }),
);

vi.mock("../../../../behavior/langy-api.ts", () => ({
  api: {
    langy: {
      answerQuestion: {
        useMutation: () => ({
          mutateAsync: (input: unknown) => answerQuestion(input),
        }),
      },
    },
  },
}));

/** The card the platform raises itself: its block names its own wait. */
const confirmation = (waitId: string): LangyDerivedChoicesCard => ({
  kind: "choices",
  blockId: `question:${waitId}:0`,
  question: 'Delete evaluator "Toxicity check" (…city)?',
  options: [
    { id: "opt-1", label: "Yes, delete" },
    { id: "opt-2", label: "No, keep it" },
  ],
});

const yes = (card: LangyDerivedChoicesCard) => ({
  card,
  selection: { blockId: card.blockId, optionIds: ["opt-1"] },
});

function renderPanel({
  waits,
  isBusy: startsBusy = true,
}: {
  waits: [string, LangyQuestionWait][];
  isBusy?: boolean;
}) {
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  const analytics = new RecordingUiAnalytics();
  const questionWaits = new Map(waits);
  const hook = renderHook(
    ({ isBusy }: { isBusy: boolean }) => {
      const resetRecovery = () => undefined;
      const lastSentRef = useRef<LangyUnsentMessage | null>(null);
      const send = useLangyPanelSend({
        projectId: "proj_1",
        isBusy,
        holdsFirstMessage: false,
        latestAssistantMessageId: void 0,
        lastSentRef,
        resetRecovery,
        sendMessage,
        restoreDraftOnFailure: useLangyDraftRestore({ lastSentRef }),
      });
      useLangyQueuedFollowUp({
        projectId: "proj_1",
        isBusy,
        holdsFirstMessage: false,
        failed: false,
        recovering: false,
        send,
      });
      return useLangyChoiceAnswer({
        projectId: "proj_1",
        isBusy,
        questionWaits,
        send,
      });
    },
    {
      initialProps: { isBusy: startsBusy },
      wrapper: ({ children }) => (
        <RecordingAnalyticsProvider analytics={analytics}>{children}</RecordingAnalyticsProvider>
      ),
    },
  );
  const endTurn = async () => {
    useLangyStore.setState({ turnPhase: "idle" });
    await act(async () => hook.rerender({ isBusy: false }));
  };
  const click = (answer: ReturnType<typeof yes>) => act(async () => hook.result.current(answer));
  const settle = (index = 0) => act(async () => requests[index]?.resolve());
  const refuse = (error: unknown) => act(async () => requests[0]?.reject(error));
  return { sendMessage, analytics, endTurn, click, settle, refuse };
}

const queued = () => useLangyMessageQueue.getState().messages;

beforeEach(() => {
  answerQuestion.mockClear();
  requests.length = 0;
  useLangyStore.setState({
    draft: "",
    turnPhase: "active",
    activeConversationId: "conv-1",
    historyLoadConversationId: "conv-1",
  });
  useLangyMessageQueue.setState({ messages: [], held: {} });
});

describe("given a confirmation card on a turn that still runs", () => {
  const card = confirmation("wait_1");
  const waits: [string, LangyQuestionWait][] = [
    ["wait_1", { waitId: "wait_1", status: "pending" }],
  ];

  describe("when I click Yes", () => {
    /** @scenario "A click while the turn still runs starts the next turn once it ends" */
    it("records the click at once and sends one follow-up when the turn ends", async () => {
      const { sendMessage, analytics, endTurn, click, settle } = renderPanel({ waits });

      await click(yes(card));
      await click(yes(card));
      await settle();

      expect(answerQuestion).toHaveBeenCalledTimes(1);
      expect(answerQuestion.mock.calls[0]?.[0]).toMatchObject({
        conversationId: "conv-1",
        waitId: "wait_1",
        answers: [{ selected: ["Yes, delete"] }],
      });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(queued()).toEqual([
        expect.objectContaining({ conversationId: "conv-1", text: "Chose: Yes, delete" }),
      ]);

      await endTurn();

      expect(sendMessage.mock.calls).toEqual([
        [
          {
            role: "user",
            parts: [
              { type: "langy-choice-selection", blockId: card.blockId, optionIds: ["opt-1"] },
              { type: "text", text: "Chose: Yes, delete" },
            ],
          },
        ],
      ]);
      expect(queued()).toEqual([]);
      expect(analytics.events).toEqual([]);
    });

    it("still sends the follow-up when the turn ends before the click is recorded", async () => {
      const { sendMessage, endTurn, click, settle } = renderPanel({ waits });

      await click(yes(card));
      await endTurn();
      expect(sendMessage).not.toHaveBeenCalled();
      await settle();

      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe("when I open another conversation before the click is recorded", () => {
    /** @scenario "A click while the turn still runs starts the next turn once it ends" */
    it("keeps the follow-up for the card's own conversation", async () => {
      const { sendMessage, endTurn, click, settle } = renderPanel({ waits });
      await click(yes(card));

      await act(async () => useLangyStore.setState({ activeConversationId: "conv-2" }));
      await endTurn();
      await settle();

      expect(sendMessage).not.toHaveBeenCalled();
      expect(queued()).toEqual([expect.objectContaining({ conversationId: "conv-1" })]);

      await act(async () => useLangyStore.setState({ activeConversationId: "conv-1" }));
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe("when I click Yes and then press Stop", () => {
    /** @scenario "A click made before Stop waits for Send now" */
    it("sends nothing on its own", async () => {
      const { sendMessage, endTurn, click, settle } = renderPanel({ waits });
      await click(yes(card));
      await settle();

      holdQueueForStop();
      await endTurn();

      expect(sendMessage).not.toHaveBeenCalled();
      expect(queued()).toHaveLength(1);
    });

    /** @scenario "A click made before Stop waits for Send now" */
    it("sends nothing on its own when the turn stops before the click is recorded", async () => {
      const { sendMessage, endTurn, click, settle } = renderPanel({ waits });
      await click(yes(card));

      holdQueueForStop();
      act(() => useLangyStore.getState().requestStop({ dispatched: true }));
      await endTurn();
      await settle();

      expect(sendMessage).not.toHaveBeenCalled();
      expect(queued()).toEqual([
        expect.objectContaining({ selection: expect.objectContaining({ blockId: card.blockId }) }),
      ]);
      expect(useLangyMessageQueue.getState().held).toEqual({ "conv-1": true });
    });
  });

  describe("when the card had stopped waiting by the time I clicked", () => {
    /** @scenario "A click while the turn still runs starts the next turn once it ends" */
    it("queues the click with the card it was on, for the platform to judge", async () => {
      const { sendMessage, endTurn, click, refuse } = renderPanel({ waits });
      await click(yes(card));

      await refuse({
        code: "langy_wait_expired",
        httpStatus: 410,
        meta: { outcome: "expired" },
      });
      await endTurn();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage.mock.calls[0]?.[0].parts[0]).toMatchObject({ blockId: card.blockId });
    });
  });

  describe("when I answer two cards", () => {
    const second = confirmation("wait_2");
    let panel: ReturnType<typeof renderPanel>;

    beforeEach(async () => {
      panel = renderPanel({
        waits: [...waits, ["wait_2", { waitId: "wait_2", status: "pending" }]],
      });
      await panel.click(yes(card));
    });

    it("carries each click with its own card in one follow-up", async () => {
      const { sendMessage, endTurn, click, settle } = panel;
      await settle(0);
      await click(yes(second));
      await settle(1);

      await endTurn();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const sent = sendMessage.mock.calls[0]?.[0] as { parts: { blockId?: string }[] } | undefined;
      expect(sent?.parts.flatMap(({ blockId }) => blockId ?? [])).toEqual([
        card.blockId,
        second.blockId,
      ]);
    });

    /** @scenario "A click while the turn still runs starts the next turn once it ends" */
    it("records both when the second is clicked before the first is answered", async () => {
      const { sendMessage, endTurn, click, settle } = panel;
      await click(yes(second));

      await settle(1);
      await settle(0);
      await endTurn();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const sent = sendMessage.mock.calls[0]?.[0] as { parts: { blockId?: string }[] } | undefined;
      expect(sent?.parts.flatMap(({ blockId }) => blockId ?? []).toSorted()).toEqual([
        card.blockId,
        second.blockId,
      ]);
    });
  });
});

describe("given a card clicked when no turn runs", () => {
  /** @scenario "A click whose follow-up is refused waits for Send now" */
  it("holds the click in the queue when its send is refused", async () => {
    useLangyStore.setState({ turnPhase: "idle" });
    const card = confirmation("wait_1");
    const { sendMessage, click } = renderPanel({ waits: [], isBusy: false });
    sendMessage.mockRejectedValue(new Error("refused"));

    await click(yes(card));

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual([
      expect.objectContaining({ selection: expect.objectContaining({ blockId: card.blockId }) }),
    ]);
    expect(useLangyMessageQueue.getState().held).toEqual({ "conv-1": true });
  });
});

describe("given a question the running turn is waiting on", () => {
  /** @scenario "A click the running turn is waiting on starts no turn" */
  it("answers the wait and queues nothing", async () => {
    const card = { ...confirmation("call_1"), question: "Which agent?" };
    const { sendMessage, endTurn, click, settle } = renderPanel({
      waits: [["call_1", { waitId: "wait_9", status: "pending" }]],
    });

    await click(yes(card));
    await settle();
    await endTurn();

    expect(answerQuestion).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

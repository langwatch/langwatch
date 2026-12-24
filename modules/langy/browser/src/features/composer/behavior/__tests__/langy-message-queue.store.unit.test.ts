/**
 * @see modules/langy/specs/langy-queue-while-busy.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  firstSendKey,
  isQueueHeld,
  type LangyQueuedMessage,
  useLangyMessageQueue,
} from "../langy-message-queue.store.ts";

const queued = (id: string, conversationId: string | null): LangyQueuedMessage => ({
  id,
  conversationId,
  text: `message ${id}`,
  images: [],
});

beforeEach(() => {
  useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [] });
  useLangyStore.setState({ activeConversationId: null, awaitingFirstSend: null });
});

/** A new chat on screen whose first send, `id`, still waits for its ids. */
function newChatWaitingForIds(id: number) {
  useLangyStore.setState({
    activeConversationId: null,
    historyLoadConversationId: null,
    awaitingFirstSend: {
      id,
      epoch: useLangyStore.getState().conversationEpoch,
      visibility: "private",
      text: null,
      leftForPage: false,
      stopPending: false,
      pageChatSent: false,
    },
  });
}

const waitingWith = (key: string) =>
  useLangyMessageQueue.getState().behindLeftFirstSend.filter((m) => m.conversationId === key);

describe("useLangyMessageQueue", () => {
  /** @scenario Queued messages go as one follow-up turn when the turn ends */
  it("hands a conversation's messages back in order and leaves the queue empty", () => {
    const queue = useLangyMessageQueue.getState();
    queue.enqueue(queued("a", "conv-1"));
    queue.enqueue(queued("b", "conv-2"));
    queue.enqueue(queued("c", "conv-1"));

    expect(queue.takeAll("conv-1").map((message) => message.id)).toEqual(["a", "c"]);
    expect(useLangyMessageQueue.getState().messages.map((message) => message.id)).toEqual(["b"]);
  });

  /** @scenario A queued message can be removed */
  it("takes one message out by id", () => {
    const queue = useLangyMessageQueue.getState();
    queue.enqueue(queued("a", "conv-1"));
    queue.enqueue(queued("b", "conv-1"));

    expect(queue.takeOne("a")?.text).toBe("message a");
    expect(useLangyMessageQueue.getState().messages.map((message) => message.id)).toEqual(["b"]);
  });

  /** @scenario A queued message waits for its own conversation */
  it("moves messages and their hold to the conversation that got an id", () => {
    const queue = useLangyMessageQueue.getState();
    queue.enqueue(queued("a", null));
    queue.hold(null);

    queue.adopt("conv-new");

    const state = useLangyMessageQueue.getState();
    expect(state.messages[0]?.conversationId).toBe("conv-new");
    expect(isQueueHeld({ held: state.held, conversationId: "conv-new" })).toBe(true);
    expect(isQueueHeld({ held: state.held, conversationId: null })).toBe(false);
  });

  /** @scenario Queued messages outlive closing and reopening the panel */
  it("keeps queued messages when the panel closes and opens again", () => {
    useLangyMessageQueue.getState().enqueue(queued("a", "conv-1"));

    useLangyStore.getState().closePanel();
    useLangyStore.getState().togglePanel();

    expect(useLangyMessageQueue.getState().messages.map((message) => message.id)).toEqual(["a"]);
  });
});

describe("given a new chat's first message waits for team access in one project", () => {
  /** @scenario A first message waiting for team access never goes to another project */
  it("drops it, and its hold, when the panel moves to another project", () => {
    useLangyStore.getState().resetForProject("project-a");
    const queue = useLangyMessageQueue.getState();
    queue.enqueue(queued("a", null));
    queue.hold(null);

    useLangyStore.getState().resetForProject("project-b");

    expect(useLangyMessageQueue.getState().messages).toEqual([]);
    expect(useLangyMessageQueue.getState().held).toEqual({});
  });

  it("keeps it while the panel stays in the same project", () => {
    useLangyStore.getState().resetForProject("project-a");
    useLangyMessageQueue.getState().enqueue(queued("a", null));

    useLangyStore.getState().resetForProject("project-a");

    expect(useLangyMessageQueue.getState().messages.map((message) => message.id)).toEqual(["a"]);
  });
});

describe("given a page leaves a team first send while words wait in a later new chat", () => {
  // review r5043602787
  it("does not move the later new chat's words into the team chat's queue", () => {
    newChatWaitingForIds(1);
    useLangyStore.getState().startNewConversation();
    useLangyMessageQueue.getState().enqueue(queued("private", null));
    useLangyStore.getState().startPageChat();

    useLangyMessageQueue
      .getState()
      .adoptLeftFirstSend({ firstSendId: 1, conversationId: "conv-team" });

    expect(
      useLangyMessageQueue
        .getState()
        .messages.filter((message) => message.conversationId === "conv-team"),
    ).toEqual([]);
  });
});

describe("given words wait in a new chat whose first send waits for its ids", () => {
  /** @scenario "A new chat's queued words never go into the next new chat" */
  it("keeps them with that chat's first send when another new chat starts", () => {
    newChatWaitingForIds(7);
    useLangyMessageQueue.getState().enqueue(queued("a", null));
    useLangyMessageQueue.getState().hold(null);

    useLangyStore.getState().startNewConversation();

    const state = useLangyMessageQueue.getState();
    expect(state.messages).toEqual([]);
    expect(isQueueHeld({ held: state.held, conversationId: null })).toBe(false);
    expect(waitingWith(firstSendKey(7)).map((m) => m.id)).toEqual(["a"]);
  });

  /** @scenario "A new chat's queued words never go into a conversation picked from Recent chats" */
  it("keeps them with that chat's first send when a conversation is picked", () => {
    newChatWaitingForIds(8);
    useLangyMessageQueue.getState().enqueue(queued("a", null));

    useLangyStore.getState().selectConversation("conv-team");

    expect(useLangyMessageQueue.getState().messages).toEqual([]);
    expect(waitingWith(firstSendKey(8)).map((m) => m.id)).toEqual(["a"]);
  });

  it("gives them to that first send's conversation once its ids arrive, held for Send now", () => {
    newChatWaitingForIds(9);
    useLangyMessageQueue.getState().enqueue(queued("a", null));
    useLangyStore.getState().startNewConversation();

    useLangyMessageQueue
      .getState()
      .adoptLeftFirstSend({ firstSendId: 9, conversationId: "conv-9" });

    const state = useLangyMessageQueue.getState();
    expect(state.messages).toEqual([
      expect.objectContaining({ id: "a", conversationId: "conv-9" }),
    ]);
    expect(isQueueHeld({ held: state.held, conversationId: "conv-9" })).toBe(true);
    expect(state.behindLeftFirstSend).toEqual([]);
  });

  it("never gives them to another first send's conversation", () => {
    newChatWaitingForIds(10);
    useLangyMessageQueue.getState().enqueue(queued("a", null));
    useLangyStore.getState().startNewConversation();

    useLangyMessageQueue
      .getState()
      .adoptLeftFirstSend({ firstSendId: 11, conversationId: "conv-11" });
    useLangyMessageQueue.getState().returnLeftFirstSend(11);

    expect(useLangyMessageQueue.getState().messages).toEqual([]);
    expect(waitingWith(firstSendKey(10)).map((m) => m.id)).toEqual(["a"]);
  });
});

describe("given words wait in a new chat with no send waiting for ids", () => {
  /** @scenario "Words queued behind a failed first send go once its new chat is left" */
  it("drops them, and their hold, when the next new chat starts", () => {
    useLangyMessageQueue.getState().enqueue(queued("a", null));
    useLangyMessageQueue.getState().hold(null);

    useLangyStore.getState().startNewConversation();

    const state = useLangyMessageQueue.getState();
    expect(state.messages).toEqual([]);
    expect(state.behindLeftFirstSend).toEqual([]);
    expect(state.held).toEqual({});
  });
});

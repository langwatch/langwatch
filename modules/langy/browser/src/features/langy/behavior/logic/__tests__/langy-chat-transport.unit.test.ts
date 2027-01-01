/**
 * The Langy chat transport is the browser's critical turn-start path (S2 D): it chooses
 * create vs continue, adopts the ids the server mints, and surfaces a rejected
 * turn-start to `useChat().error`.
 */

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import {
  createLangyChatTransport,
  LANGY_TURN_STREAM_MAX_REATTACHES,
  LANGY_TURN_STREAM_REATTACH_DELAY_MS,
  type LangyChatTransportDeps,
  type LangyTurnClient,
  type LangyTurnRequestContext,
} from "../langy-chat-transport.ts";

/**
 * What a tRPC subscription hands back.
 */
type Unsubscribable = { unsubscribe: () => void };

const mutation = vi.fn();
const subscription = vi.fn<(path: string, input: unknown, opts: unknown) => Unsubscribable>(() => ({
  unsubscribe: vi.fn(),
}));

// The spies receive the dotted path so the assertions still name the procedure.
const client: LangyTurnClient = {
  langy: {
    createConversation: {
      mutate: (input: unknown) => mutation("langy.createConversation", input),
    },
    continueConversation: {
      mutate: (input: unknown) => mutation("langy.continueConversation", input),
    },
    onTurnStream: {
      subscribe: (input: unknown, opts: unknown) => subscription("langy.onTurnStream", input, opts),
    },
  },
};

function makeTransport(
  context: Partial<LangyTurnRequestContext> = {},
  over: Partial<LangyChatTransportDeps> = {},
) {
  const onIds = vi.fn(() => true);
  const deps: LangyChatTransportDeps = {
    client,
    getContext: () => ({
      projectId: "p1",
      conversationId: null,
      ...context,
    }),
    onSendStart: vi.fn(() => ({ firstSendId: 1 })),
    onIds,
    onSignal: vi.fn(),
    onTurnSettled: vi.fn(),
    ...over,
  };
  return { transport: createLangyChatTransport(deps), onIds };
}

type SendOptions = Parameters<ReturnType<typeof createLangyChatTransport>["sendMessages"]>[0];

const options = (over: Partial<SendOptions> = {}): SendOptions => ({
  trigger: "submit-message",
  chatId: "chat-1",
  messageId: undefined,
  abortSignal: undefined,
  messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] }],
  ...over,
});

describe("createLangyChatTransport", () => {
  beforeEach(() => {
    mutation.mockReset();
    mutation.mockResolvedValue({ conversationId: "conv-1", turnId: "turn-1" });
    subscription.mockClear();
  });

  describe("when no conversation id yet (a fresh conversation)", () => {
    it("starts the turn via langy.createConversation and adopts the minted ids", async () => {
      const { transport, onIds } = makeTransport({ conversationId: null });
      await transport.sendMessages(options());

      expect(mutation).toHaveBeenCalledTimes(1);
      const [path, input] = mutation.mock.calls[0]!;
      expect(path).toBe("langy.createConversation");
      expect(input).not.toHaveProperty("conversationId");
      expect(input).toMatchObject({ projectId: "p1" });
      expect(onIds).toHaveBeenCalledWith({
        conversationId: "conv-1",
        turnId: "turn-1",
        projectId: "p1",
        sentTo: null,
        firstSendId: 1,
      });
    });

    it("sends only the user's own messages on a create", async () => {
      // Starting a new chat while the previous reply streams leaves the old
      // assistant message in useChat state; a create must not seed the new
      // conversation (or its title) with it.
      const { transport } = makeTransport({ conversationId: null });
      await transport.sendMessages(
        options({
          messages: [
            {
              id: "m0",
              role: "assistant",
              parts: [{ type: "text", text: "the previous reply" }],
            },
            { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
          ],
        }),
      );

      const [, input] = mutation.mock.calls[0]!;
      expect((input as { messages: { role: string }[] }).messages).toEqual([
        { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ]);
    });

    it("sends only THIS message, not the previous conversation's questions", async () => {
      // Dropping the assistant turns is not enough. The state that survives a
      // mid-stream new chat holds the old USER messages too, and sending those
      // seeds the new conversation, and the title generated from it, with
      // questions the user did not just ask.
      const { transport } = makeTransport({ conversationId: null });
      await transport.sendMessages(
        options({
          messages: [
            {
              id: "m0",
              role: "user",
              parts: [{ type: "text", text: "the previous question" }],
            },
            {
              id: "m1",
              role: "assistant",
              parts: [{ type: "text", text: "the previous reply" }],
            },
            { id: "m2", role: "user", parts: [{ type: "text", text: "hi" }] },
          ],
        }),
      );

      const [, input] = mutation.mock.calls[0]!;
      expect((input as { messages: { id: string }[] }).messages).toEqual([
        { id: "m2", role: "user", parts: [{ type: "text", text: "hi" }] },
      ]);
    });

    describe("when choosing the turn's idempotency key", () => {
      const keyOf = (call: number) =>
        (mutation.mock.calls[call]![1] as { idempotencyKey: string }).idempotencyKey;
      const userMessage = (id: string) => ({
        id,
        role: "user" as const,
        parts: [{ type: "text" as const, text: "hi" }],
      });

      it("repeats the key when the same send is retried, so the retry dedupes", async () => {
        const { transport } = makeTransport({ conversationId: null });

        await transport.sendMessages(options({ messages: [userMessage("m1")] }));
        await transport.sendMessages(options({ messages: [userMessage("m1")] }));

        expect(keyOf(1)).toBe(keyOf(0));
      });

      it("uses a new key when the same text is sent again as a new message", async () => {
        const { transport } = makeTransport({ conversationId: null });

        await transport.sendMessages(options({ messages: [userMessage("m1")] }));
        await transport.sendMessages(options({ messages: [userMessage("m2")] }));

        expect(keyOf(1)).not.toBe(keyOf(0));
      });

      it("uses a new key for every regenerate of the same message", async () => {
        const { transport } = makeTransport({ conversationId: null });
        const regenerate = options({
          trigger: "regenerate-message",
          messages: [userMessage("m1")],
        });

        await transport.sendMessages(options({ messages: [userMessage("m1")] }));
        await transport.sendMessages(regenerate);
        await transport.sendMessages(regenerate);

        expect(new Set([keyOf(0), keyOf(1), keyOf(2)]).size).toBe(3);
      });
    });
  });

  describe("when an active conversation id", () => {
    /** @scenario A message typed into a reopened conversation continues it */
    it("continues via langy.continueConversation carrying that conversation id", async () => {
      const { transport } = makeTransport({ conversationId: "conv-active" });
      await transport.sendMessages(options());

      expect(mutation).toHaveBeenCalledTimes(1);
      const [path, input] = mutation.mock.calls[0]!;
      expect(path).toBe("langy.continueConversation");
      expect(input).toMatchObject({ conversationId: "conv-active" });
    });

    it("ignores a pending warm id once a conversation is active", async () => {
      const { transport } = makeTransport({
        conversationId: "conv-active",
        pendingConversationId: "conv-warmed",
      });
      await transport.sendMessages(options());

      const [path, input] = mutation.mock.calls[0]!;
      expect(path).toBe("langy.continueConversation");
      expect(input).toMatchObject({ conversationId: "conv-active" });
    });
  });

  describe("when a pending conversation id from a panel-open warm", () => {
    /** @scenario The first message adopts the warmed conversation */
    it("creates the conversation under the warmed id so the turn reuses the warm worker", async () => {
      const { transport } = makeTransport({
        conversationId: null,
        pendingConversationId: "conv-warmed",
      });
      await transport.sendMessages(options());

      const [path, input] = mutation.mock.calls[0]!;
      expect(path).toBe("langy.createConversation");
      expect(input).toMatchObject({ conversationId: "conv-warmed" });
    });
  });

  describe("when the new chat carries the kind it asks to be", () => {
    /** Spec: specs/langy/team-conversation.feature */
    it("asks for it on the create that starts the conversation", async () => {
      const { transport } = makeTransport({ conversationId: null, visibility: "team" });
      await transport.sendMessages(options());

      const [path, input] = mutation.mock.calls[0]!;
      expect(path).toBe("langy.createConversation");
      expect(input).toMatchObject({ visibility: "team" });
    });

    it("never sends it on a turn that continues a conversation", async () => {
      const { transport } = makeTransport({ conversationId: "conv-9", visibility: "team" });
      await transport.sendMessages(options());

      const [path, input] = mutation.mock.calls[0]!;
      expect(path).toBe("langy.continueConversation");
      expect(input).not.toHaveProperty("visibility");
    });
  });

  describe("when the kind on screen changes while the create waits for its ids", () => {
    /** @scenario "A new chat is recorded as the kind it was sent as" */
    it("hands the ids back with the kind the send asked for when it left", async () => {
      let visibility: "private" | "team" = "private";
      let answer!: (ids: { conversationId: string; turnId: string }) => void;
      mutation.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { transport, onIds } = makeTransport(
        {},
        {
          getContext: () => ({ projectId: "p1", conversationId: null, visibility }),
        },
      );

      const sent = transport.sendMessages(options());
      visibility = "team";
      answer({ conversationId: "conv-1", turnId: "turn-1" });
      await sent;

      expect(onIds).toHaveBeenCalledWith(expect.objectContaining({ sentAs: "private" }));
    });
  });

  describe("when the turn start is stopped before its ids arrive", () => {
    it("ends the send at once and still hands its late ids to the panel, never streaming them", async () => {
      let answer!: (ids: { conversationId: string; turnId: string }) => void;
      mutation.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const onSendFailed = vi.fn(() => false);
      const { transport, onIds } = makeTransport(
        { conversationId: null, visibility: "team" },
        { onSendFailed },
      );
      const controller = new AbortController();

      const sent = transport.sendMessages(options({ abortSignal: controller.signal }));
      controller.abort();
      await expect(sent).rejects.toMatchObject({ name: "AbortError" });
      expect(onIds).not.toHaveBeenCalled();

      answer({ conversationId: "conv-1", turnId: "turn-1" });
      await vi.waitFor(() =>
        expect(onIds).toHaveBeenCalledWith({
          conversationId: "conv-1",
          turnId: "turn-1",
          projectId: "p1",
          sentTo: null,
          sentAs: "team",
          firstSendId: 1,
          stopped: true,
        }),
      );
      expect(onSendFailed).not.toHaveBeenCalled();
      expect(subscription).not.toHaveBeenCalled();
    });

    it("hands its late failure to the panel as one that followed a stop", async () => {
      let fail!: (error: Error) => void;
      mutation.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
      const onSendFailed = vi.fn(() => false);
      const { transport, onIds } = makeTransport({ conversationId: null }, { onSendFailed });
      const controller = new AbortController();

      const sent = transport.sendMessages(options({ abortSignal: controller.signal }));
      controller.abort();
      await expect(sent).rejects.toMatchObject({ name: "AbortError" });
      expect(onSendFailed).not.toHaveBeenCalled();

      fail(new Error("create failed"));
      await vi.waitFor(() =>
        expect(onSendFailed).toHaveBeenCalledWith({
          conversationId: null,
          firstSendId: 1,
          aborted: true,
        }),
      );
      expect(onIds).not.toHaveBeenCalled();
    });

    it("still hands its words back as not sent when the panel throws taking its late ids", async () => {
      let answer!: (ids: { conversationId: string; turnId: string }) => void;
      mutation.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const onHandOverFailed = vi.fn();
      const throwingOnIds = vi.fn((): boolean => {
        throw new Error("panel callback failed");
      });
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { transport } = makeTransport(
        { conversationId: null },
        { onIds: throwingOnIds, onHandOverFailed },
      );
      const controller = new AbortController();

      const sent = transport.sendMessages(options({ abortSignal: controller.signal }));
      controller.abort();
      await expect(sent).rejects.toMatchObject({ name: "AbortError" });

      answer({ conversationId: "conv-1", turnId: "turn-1" });
      await vi.waitFor(() => expect(onHandOverFailed).toHaveBeenCalledWith(1));
      expect(throwingOnIds).toHaveBeenCalledTimes(1);
      logged.mockRestore();
    });
  });

  describe("when per-send context (model override + composer chips)", () => {
    /** @scenario "The captured context rides along with the turn I send" */
    it("threads only the present fields onto the turn input", async () => {
      const { transport } = makeTransport({
        conversationId: null,
        modelOverride: "openai/gpt-5-mini",
        pageContext: [{ kind: "trace", id: "t-1" }] as never,
        skills: [],
      });
      await transport.sendMessages(options({ trigger: "submit-message" }));

      const [, input] = mutation.mock.calls[0]!;
      expect(input).toMatchObject({
        modelOverride: "openai/gpt-5-mini",
        trigger: "submit-message",
        pageContext: [{ kind: "trace", id: "t-1" }],
      });
      // An empty skills array is omitted, not sent as [].
      expect(input).not.toHaveProperty("skills");
      expect(input).not.toHaveProperty("pageActions");
    });

    it("says which live actions the open page answers", async () => {
      const { transport } = makeTransport({ conversationId: null, pageActions: ["monitor"] });
      await transport.sendMessages(options());

      const [, input] = mutation.mock.calls[0]!;
      expect(input).toMatchObject({ pageActions: ["monitor"] });
    });
  });

  describe("when the turn-start mutation rejects", () => {
    it("propagates the error to useChat and never subscribes to a stream", async () => {
      mutation.mockRejectedValue(new Error("boom"));
      const { transport, onIds } = makeTransport({ conversationId: null });

      await expect(transport.sendMessages(options())).rejects.toThrow("boom");
      expect(onIds).not.toHaveBeenCalled();
      expect(subscription).not.toHaveBeenCalled();
    });
  });

  describe("when a full send round-trip", () => {
    it("resolves the send, adopts the ids and opens the live stream", async () => {
      const { transport, onIds } = makeTransport({ conversationId: null });

      await expect(transport.sendMessages(options())).resolves.toBeDefined();
      expect(mutation).toHaveBeenCalledTimes(1);
      expect(onIds).toHaveBeenCalledWith({
        conversationId: "conv-1",
        turnId: "turn-1",
        projectId: "p1",
        sentTo: null,
        firstSendId: 1,
      });
      // And it got far enough to open the live stream.
      expect(subscription).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a send starts", () => {
    it("tells the panel before it starts the turn, so the panel knows where it left from", async () => {
      const calls: string[] = [];
      const { transport } = makeTransport(
        {},
        {
          onSendStart: () => (calls.push("send start"), { firstSendId: 1 }),
          onIds: () => (calls.push("named"), true),
        },
      );

      await transport.sendMessages(options());

      expect(calls).toEqual(["send start", "named"]);
    });
  });

  describe("when the panel no longer belongs to the project the send started in", () => {
    it("streams nothing and never attaches to the turn", async () => {
      const onIds = vi.fn(() => false);
      const onTurnSettled = vi.fn();
      const { transport } = makeTransport({ conversationId: null }, { onIds, onTurnSettled });

      const stream = await transport.sendMessages(options());

      expect((await stream.getReader().read()).done).toBe(true);
      expect(subscription).not.toHaveBeenCalled();
      expect(onTurnSettled).not.toHaveBeenCalled();
    });
  });

  describe("when the live stream carries plan and sub-status entries", () => {
    /** Grab the onData callback the transport handed the subscription. */
    function streamHandlers() {
      const opts = subscription.mock.calls[0]![2] as {
        onData: (entry: unknown) => void;
        onComplete: () => void;
      };
      return opts;
    }

    let onSignal: Mock<NonNullable<LangyChatTransportDeps["onSignal"]>>;
    let onData: (entry: unknown) => void;

    beforeEach(async () => {
      onSignal = vi.fn();
      const { transport } = makeTransport({ conversationId: null }, { onSignal });
      await transport.sendMessages(options());
      ({ onData } = streamHandlers());
    });

    it("routes a plan snapshot to onSignal and retires the cold-start status once", async () => {
      // The manager's cold-window placeholder, then the first real output (plan).
      onData({ type: "status", status: "Starting Langy…" });
      onData({
        type: "plan",
        items: [{ content: "Find the slow traces", status: "in_progress" }],
      });

      // The plan reached the store…
      expect(onSignal).toHaveBeenCalledWith({
        type: "plan",
        items: [{ content: "Find the slow traces", status: "in_progress" }],
      });
      // …and the first output cleared the cold-start status exactly once.
      const cleared = onSignal.mock.calls.filter(([s]) => s.type === "status" && s.status === "");
      expect(cleared).toHaveLength(1);
    });

    it("marks a pre-output status as readiness and a post-output status as real", async () => {
      // A replayed stream re-delivers the readiness placeholder after the
      // answer is already on screen; the flag is what lets the panel suppress
      // it there instead of rendering "Thinking…" under the visible reply.

      onData({ type: "status", status: "Thinking…" });
      onData({ type: "delta", text: "Sure —" });
      onData({ type: "status", status: "Analysing 1,204 traces…" });

      const statuses = onSignal.mock.calls
        .map(([s]) => s)
        .filter((s) => s.type === "status" && s.status !== "");
      expect(statuses).toEqual([
        { type: "status", status: "Thinking…", readiness: true },
        {
          type: "status",
          status: "Analysing 1,204 traces…",
          readiness: false,
        },
      ]);
    });

    /** @scenario "The retry line shows on a turn that picks up after an answered card" */
    it("marks only the first pre-output status as readiness, so a retry line before output stays real", async () => {
      // The manager's "Thinking…" is the one placeholder. A retry line the
      // worker sends before its first output is not one: on a turn that already
      // shows a card, the panel hides readiness statuses, and the retry line
      // would vanish with it.
      onData({ type: "status", status: "Thinking…" });
      onData({ type: "status", status: "Retrying (1 of 5)" });
      onData({ type: "status", status: "" });

      expect(onSignal.mock.calls.map(([s]) => s)).toEqual([
        { type: "status", status: "Thinking…", readiness: true },
        { type: "status", status: "Retrying (1 of 5)", readiness: false },
        { type: "status", status: "", readiness: false },
      ]);
    });

    it("shows a mid-turn sub-status between outputs (not wiped by the cold-start clear)", async () => {
      // First output fires the one-shot cold-start clear…
      onData({ type: "delta", text: "Looking…" });
      onSignal.mockClear();
      // …so a LATER sub-status passes straight through to the status line, and
      // its own end-of-step clear ("") does too — statuses show between outputs.
      onData({ type: "status", status: "Searching traces…" });
      onData({ type: "status", status: "" });

      expect(onSignal).toHaveBeenNthCalledWith(1, {
        type: "status",
        status: "Searching traces…",
        readiness: false,
      });
      expect(onSignal).toHaveBeenNthCalledWith(2, {
        type: "status",
        status: "",
        readiness: false,
      });
    });
  });

  describe("when the live stream terminates", () => {
    function handlers() {
      return subscription.mock.calls[0]![2] as {
        onData: (entry: unknown) => void;
        onError: (err: unknown) => void;
        onComplete: () => void;
      };
    }

    let onTurnSettled: Mock<NonNullable<LangyChatTransportDeps["onTurnSettled"]>>;

    beforeEach(async () => {
      onTurnSettled = vi.fn();
      const { transport } = makeTransport({}, { onTurnSettled });
      await transport.sendMessages(options());
    });

    it("reports reason 'end' for the genuine end-of-turn frame", async () => {
      handlers().onData({ type: "end" });

      expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith({ reason: "end" });
    });

    it("reports reason 'error' for an error frame", async () => {
      handlers().onData({ type: "error", error: "it broke" });

      expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith({
        reason: "error",
      });
    });

    it("reports reason 'closed' for a silent subscription completion", async () => {
      // A quiet worker's stream closing is NOT the answer finishing — the
      // caller must keep trusting the durable fold, so the reason says so.

      handlers().onComplete();

      expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith({
        reason: "closed",
      });
    });

    it("settles exactly once even when the close races the end frame", async () => {
      handlers().onData({ type: "end" });
      handlers().onComplete();

      expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith({ reason: "end" });
    });
  });

  describe("when the connection to a running turn is lost", () => {
    type StreamHandlers = {
      onData: (entry: unknown) => void;
      onError: (err: unknown) => void;
      onComplete: () => void;
    };
    const handlersOf = (call: number) => subscription.mock.calls[call]![2] as StreamHandlers;

    let onTurnSettled: Mock<NonNullable<LangyChatTransportDeps["onTurnSettled"]>>;
    let onWireEntry: Mock<NonNullable<LangyChatTransportDeps["onWireEntry"]>>;
    let chunks: { type: string; errorText?: string; delta?: string }[];
    let done: Promise<void>;

    beforeEach(async () => {
      vi.useFakeTimers();
      onTurnSettled = vi.fn();
      onWireEntry = vi.fn();
      const { transport } = makeTransport({}, { onTurnSettled, onWireEntry });
      const stream = await transport.sendMessages(options());
      chunks = [];
      done = (async () => {
        const reader = stream.getReader();
        for (;;) {
          const { value, done: finished } = await reader.read();
          if (finished) return;
          chunks.push(value as { type: string });
        }
      })();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A lost connection follows the running turn instead of failing it" */
    it("reattaches to the same turn instead of failing it", async () => {
      handlersOf(0).onData({ type: "delta", text: "Looking", cursor: "100-0" });
      handlersOf(0).onError(new Error("SSE connection failed after 5 attempts"));

      expect(onTurnSettled).not.toHaveBeenCalled();
      vi.advanceTimersByTime(LANGY_TURN_STREAM_REATTACH_DELAY_MS);
      expect(subscription).toHaveBeenCalledTimes(2);
      expect(subscription.mock.calls[1]![1]).toEqual({
        projectId: "p1",
        conversationId: "conv-1",
        turnId: "turn-1",
      });

      handlersOf(1).onData({ type: "delta", text: "Looking", cursor: "100-0" });
      handlersOf(1).onData({ type: "delta", text: " at the traces", cursor: "101-0" });
      handlersOf(1).onData({ type: "end", cursor: "102-0" });
      await done;

      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
      expect(chunks.filter((c) => c.type === "text-delta").map((c) => c.delta)).toEqual([
        "Looking",
        " at the traces",
      ]);
      expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith({ reason: "end" });
    });

    /** @scenario "A lost connection follows the running turn instead of failing it" */
    it("skips what a reopened connection replays", async () => {
      handlersOf(0).onData({ type: "delta", text: "one", cursor: "100-0" });
      handlersOf(0).onData({ type: "delta", text: "two", cursor: "100-1" });
      handlersOf(0).onData({ type: "delta", text: "one", cursor: "100-0" });
      handlersOf(0).onData({ type: "delta", text: "two", cursor: "100-1" });
      handlersOf(0).onData({ type: "delta", text: "three", cursor: "101-0" });
      handlersOf(0).onData({ type: "end", cursor: "102-0" });
      await done;

      expect(chunks.filter((c) => c.type === "text-delta").map((c) => c.delta)).toEqual([
        "one",
        "two",
        "three",
      ]);
      expect(onWireEntry).toHaveBeenCalledTimes(4);
    });

    /** @scenario "A reattach to a turn longer than its buffer drops nothing it had not shown" */
    it("skips by cursor when the replayed buffer was trimmed", async () => {
      const shown = Array.from({ length: 2500 }, (_, i) => `t${i}`);
      shown.forEach((text, i) =>
        handlersOf(0).onData({ type: "delta", text, cursor: `${1000 + i}-0` }),
      );
      handlersOf(0).onError(new Error("SSE connection failed after 5 attempts"));
      vi.advanceTimersByTime(LANGY_TURN_STREAM_REATTACH_DELAY_MS);

      // The buffer keeps only its last ~2000 entries, so the replay starts mid-turn.
      for (let i = 500; i < 2500; i++) {
        handlersOf(1).onData({ type: "delta", text: `t${i}`, cursor: `${1000 + i}-0` });
      }
      handlersOf(1).onData({ type: "delta", text: "new-1", cursor: "3500-0" });
      handlersOf(1).onData({ type: "delta", text: "new-2", cursor: "3501-0" });
      handlersOf(1).onData({ type: "end", cursor: "3502-0" });
      await done;

      const deltas = chunks.filter((c) => c.type === "text-delta").map((c) => c.delta);
      expect(deltas.slice(-2)).toEqual(["new-1", "new-2"]);
      expect(deltas).toHaveLength(2502);
    });

    /** @scenario "A stream the server refused by name still fails the turn" */
    it("fails at once on a refusal the server named", async () => {
      handlersOf(0).onError(new Error("langy_conversation_not_found"));
      await done;

      expect(chunks).toContainEqual({ type: "error", errorText: "langy_conversation_not_found" });
      expect(subscription).toHaveBeenCalledTimes(1);
      expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith({ reason: "error" });
    });

    /** @scenario "A lost connection follows the running turn instead of failing it" */
    it("gives the loss to the panel only after every reattach failed", async () => {
      for (let attempt = 0; attempt < LANGY_TURN_STREAM_MAX_REATTACHES; attempt++) {
        handlersOf(attempt).onError(new Error("SSE connection failed after 5 attempts"));
        vi.advanceTimersByTime(60_000);
      }
      expect(subscription).toHaveBeenCalledTimes(LANGY_TURN_STREAM_MAX_REATTACHES + 1);

      handlersOf(LANGY_TURN_STREAM_MAX_REATTACHES).onError(
        new Error("SSE connection failed after 5 attempts"),
      );
      await done;

      expect(chunks.at(-2)).toEqual({
        type: "error",
        errorText: "SSE connection failed after 5 attempts",
      });
      vi.advanceTimersByTime(60_000);
      expect(subscription).toHaveBeenCalledTimes(LANGY_TURN_STREAM_MAX_REATTACHES + 1);
    });
  });

  describe("when the live stream carries a navigate instruction", () => {
    function streamHandlers() {
      const opts = subscription.mock.calls[0]![2] as {
        onData: (entry: unknown) => void;
        onComplete: () => void;
      };
      return opts;
    }

    it("forwards it to onNavigate as a bare passthrough, not a message chunk", async () => {
      const onNavigate = vi.fn();
      const onSignal = vi.fn();
      const { transport } = makeTransport({ conversationId: null }, { onNavigate, onSignal });
      await transport.sendMessages(options());
      const { onData } = streamHandlers();

      onData({
        type: "navigate",
        href: "/demo/simulations/set_1/batch_1?openRun=run_1",
      });

      expect(onNavigate).toHaveBeenCalledWith(
        { type: "navigate", href: "/demo/simulations/set_1/batch_1?openRun=run_1" },
        "turn-1",
      );
      // Not routed through onSignal (it's not a status-line concern) and not
      // enqueued as a text/tool chunk either — a stream reader with no
      // onNavigate wired must not silently error.
      expect(onSignal).not.toHaveBeenCalled();
    });

    it("does not throw when no onNavigate dep is wired", async () => {
      const { transport } = makeTransport({ conversationId: null }, {});
      await transport.sendMessages(options());
      const { onData } = streamHandlers();

      expect(() => onData({ type: "navigate", href: "/demo/x" })).not.toThrow();
    });
  });

  describe("when the live stream carries a UI action", () => {
    function streamHandlers() {
      const opts = subscription.mock.calls[0]![2] as {
        onData: (entry: unknown) => void;
        onComplete: () => void;
      };
      return opts;
    }

    it("forwards it to onUiAction as a bare passthrough, not a message chunk", async () => {
      const onUiAction = vi.fn();
      const onSignal = vi.fn();
      const { transport } = makeTransport({ conversationId: null }, { onUiAction, onSignal });
      await transport.sendMessages(options());
      const { onData } = streamHandlers();

      const entry = {
        type: "ui",
        actionId: "a1",
        kind: "workbench.duplicateTarget",
        payload: { targetId: "t1" },
      };
      onData(entry);

      expect(onUiAction).toHaveBeenCalledWith(entry, "turn-1");
      expect(onSignal).not.toHaveBeenCalled();
    });

    it("does not throw when no onUiAction dep is wired", async () => {
      const { transport } = makeTransport({ conversationId: null }, {});
      await transport.sendMessages(options());
      const { onData } = streamHandlers();

      expect(() => onData({ type: "ui", actionId: "a1", kind: "x", payload: {} })).not.toThrow();
    });
  });

  describe("when text and tool calls alternate in one turn", () => {
    function streamHandlers() {
      const opts = subscription.mock.calls[0]![2] as {
        onData: (entry: unknown) => void;
        onComplete: () => void;
      };
      return opts;
    }

    /** Read every chunk the transport enqueues, until the stream closes. */
    function collect(stream: ReadableStream<{ type: string; id?: string }>) {
      const chunks: { type: string; id?: string }[] = [];
      const reader = stream.getReader();
      const done = (async () => {
        for (;;) {
          const next = await reader.read();
          if (next.done) return;
          chunks.push(next.value);
        }
      })();
      return { chunks, done };
    }

    let chunks: ReturnType<typeof collect>["chunks"];
    let done: Promise<void>;
    let onData: (entry: unknown) => void;

    beforeEach(async () => {
      const { transport } = makeTransport({ conversationId: null });
      const stream = await transport.sendMessages(options());
      ({ chunks, done } = collect(stream));
      ({ onData } = streamHandlers());
    });

    /**
     * A turn's prose is the paragraphs between its calls. Held in ONE text part
     * for the whole turn, the parts array said "all the text, then all the
     * tools" whatever order they arrived in — which is what drew every card
     * above the reply and grew the reply below them.
     */
    /** @scenario "A tool card sits between the paragraphs it ran between" */
    it("closes the paragraph a call interrupts and opens a new one after it", async () => {
      onData({ type: "delta", text: "Looking at the failures." });
      onData({
        type: "tool",
        id: "t1",
        name: "bash",
        phase: "start",
        input: {},
      });
      onData({
        type: "tool",
        id: "t1",
        name: "bash",
        phase: "end",
        output: "ok",
      });
      onData({ type: "delta", text: "They are all timeouts." });
      onData({ type: "end" });
      await done;

      expect(chunks.map((chunk) => chunk.type)).toEqual([
        "start",
        "text-start",
        "text-delta",
        "text-end",
        "tool-input-available",
        "tool-output-available",
        "text-start",
        "text-delta",
        "text-end",
        "finish",
      ]);
      const runs = chunks.filter((chunk) => chunk.type === "text-start").map((chunk) => chunk.id);
      expect(new Set(runs).size).toBe(2);
    });

    /**
     * Only a STARTING call ends a paragraph. An output that lands after the
     * model has moved on would otherwise cut the paragraph it is writing in
     * two, and the card would still be back where the call began.
     */
    it("leaves the open paragraph alone when a call reports its output", async () => {
      onData({
        type: "tool",
        id: "t1",
        name: "bash",
        phase: "start",
        input: {},
      });
      onData({ type: "delta", text: "While that runs," });
      onData({
        type: "tool",
        id: "t1",
        name: "bash",
        phase: "end",
        output: "ok",
      });
      onData({ type: "delta", text: " here is what I expect." });
      onData({ type: "end" });
      await done;

      expect(chunks.map((chunk) => chunk.type)).toEqual([
        "start",
        "tool-input-available",
        "text-start",
        "text-delta",
        "tool-output-available",
        "text-delta",
        "text-end",
        "finish",
      ]);
    });

    it("opens no paragraph at all for a turn that only ran tools", async () => {
      onData({
        type: "tool",
        id: "t1",
        name: "bash",
        phase: "start",
        input: {},
      });
      onData({ type: "end" });
      await done;

      expect(chunks.some((chunk) => chunk.type.startsWith("text-"))).toBe(false);
    });
  });

  describe("when reconnecting to the stream", () => {
    it("returns null when there is no adopted turn to reattach to", async () => {
      const { transport } = makeTransport({}, { getResumeTarget: () => null });
      await expect(transport.reconnectToStream!(options())).resolves.toBeNull();
      expect(subscription).not.toHaveBeenCalled();
    });

    it("subscribes to the adopted turn's stream, with no turn-start mutation", async () => {
      const { transport, onIds } = makeTransport(
        {},
        {
          getResumeTarget: () => ({ projectId: "p1", conversationId: "conv-9", turnId: "turn-9" }),
        },
      );

      const stream = await transport.reconnectToStream!(options());

      expect(stream).toBeInstanceOf(ReadableStream);
      expect(mutation).not.toHaveBeenCalled();
      expect(onIds).not.toHaveBeenCalled();
      expect(subscription).toHaveBeenCalledWith(
        "langy.onTurnStream",
        expect.objectContaining({ projectId: "p1", conversationId: "conv-9", turnId: "turn-9" }),
        expect.anything(),
      );
    });
  });
});

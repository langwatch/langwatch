/**
 * @vitest-environment jsdom
 *
 * A late stop answer settles only the turn it stopped, never one the tab moved on to.
 * @see specs/langy/langy-stop-and-resume.feature
 * @see specs/langy/team-conversation.feature
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stopAnswer: { resolve: () => void; reject: (error: unknown) => void } = {
  resolve: () => undefined,
  reject: () => undefined,
};
const invalidateMessages = vi.fn();
const fetchMessages = vi.fn();
const showErrorToast = vi.fn();
const stopTurn = vi.fn(
  () =>
    new Promise<{ stopped: boolean }>((resolve, reject) => {
      stopAnswer.resolve = () => resolve({ stopped: true });
      stopAnswer.reject = reject;
    }),
);

vi.mock("@langwatch/browser-host/errors", () => ({
  showErrorToast,
  isHandledByGlobalHandler: () => false,
}));

vi.mock("../../../../behavior/langy-api.ts", () => ({
  api: {
    useUtils: () => ({
      langy: { messages: { invalidate: invalidateMessages, fetch: fetchMessages } },
      dashboardWidgets: { list: { invalidate: () => Promise.resolve() } },
      graphs: { getAll: { invalidate: () => Promise.resolve() } },
    }),
    langy: {
      stopTurn: {
        useMutation: () => ({
          mutateAsync: stopTurn,
        }),
      },
    },
  },
}));

const { useLangyStore } = await import("../../../../behavior/langy.store.ts");
const { useLangyPanelStop } = await import("../panel/use-langy-panel-stop.ts");
const { useLangyChatEngine } = await import("../use-langy-chat-engine.ts");
const { useLangyAdoptedTurnResume } = await import("../panel/use-langy-engine-sync.ts");

const timedOut = {
  data: { error: { code: "langy_team_check_timed_out", httpStatus: 503, retryable: true } },
};

/** The record read on a refusal: the stopped turn is still the one running. */
const recordStillRunning = {
  messages: [],
  isTurnInFlight: true,
  inFlightTurnId: "turn-1",
};

async function refuseStop(error: unknown): Promise<void> {
  await act(async () => {
    stopAnswer.reject(error);
    // The refusal reads the record before it reattaches: let that read answer.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** The server's turn buffer as a new subscription receives it: the whole turn from its start. */
function replayFromTurnStart(): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      controller.enqueue({ type: "start" });
      controller.enqueue({ type: "text-start", id: "t1" });
      controller.enqueue({ type: "text-delta", id: "t1", delta: "Hello " });
      controller.enqueue({ type: "text-delta", id: "t1", delta: "world" });
      controller.enqueue({ type: "text-end", id: "t1" });
      controller.enqueue({ type: "finish" });
      controller.close();
    },
  });
}

function startStoppedTurn() {
  const store = useLangyStore.getState();
  store.selectConversation("conv-1");
  store.beginTurn({ conversationId: "conv-1", turnId: "turn-1" });
  store.setTurnStatus("Reading the traces");
}

async function pressStopAndAnswer(handleStop: () => void, moveOn: () => void): Promise<void> {
  act(() => handleStop());
  moveOn();
  await act(async () => {
    stopAnswer.resolve();
    await Promise.resolve();
  });
}

describe("useLangyPanelStop settling a stopped turn", () => {
  beforeEach(() => {
    useLangyStore.getState().resetForScope({});
    invalidateMessages.mockClear();
    fetchMessages.mockReset();
    fetchMessages.mockResolvedValue(recordStillRunning);
    showErrorToast.mockClear();
    stopTurn.mockClear();
  });
  afterEach(() => useLangyStore.getState().resetForScope({}));

  describe("given the stop answers while the tab still holds the stopped turn", () => {
    /** @scenario A confirmed stop hands the composer back even when no update reaches the tab */
    it("settles it to idle and clears its live lines", async () => {
      startStoppedTurn();
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream: async () => {},
          applyHistory: () => undefined,
        }),
      );

      await pressStopAndAnswer(result.current, () => undefined);

      expect(useLangyStore.getState().turnPhase).toBe("idle");
      expect(useLangyStore.getState().turnStatus).toBeNull();
    });
  });

  describe("given the tab moved on to a different turn when the stop answers", () => {
    /** @scenario A late stop answer leaves a newer turn alone */
    it("leaves that turn's composer state and live lines untouched", async () => {
      startStoppedTurn();
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream: async () => {},
          applyHistory: () => undefined,
        }),
      );

      await pressStopAndAnswer(result.current, () => {
        const store = useLangyStore.getState();
        store.settleTurn("turn-1");
        store.beginTurn({ conversationId: "conv-1", turnId: "turn-2" });
        store.setTurnStatus("Newer turn working");
      });

      const after = useLangyStore.getState();
      expect(after.activeTurnId).toBe("turn-2");
      expect(after.turnPhase).toBe("active");
      expect(after.turnStatus).toBe("Newer turn working");
      expect(invalidateMessages).toHaveBeenCalled();
    });
  });

  describe("given a new send began, still unnamed, when the stop answers", () => {
    /** @scenario A late stop answer leaves a newer turn alone */
    it("does not settle the fresh send to idle", async () => {
      startStoppedTurn();
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream: async () => {},
          applyHistory: () => undefined,
        }),
      );

      await pressStopAndAnswer(result.current, () => {
        const store = useLangyStore.getState();
        store.settleTurn("turn-1");
        store.beginSend();
        store.setTurnStatus("Sending");
      });

      const after = useLangyStore.getState();
      expect(after.turnPhase).not.toBe("idle");
      expect(after.turnStatus).toBe("Sending");
    });
  });

  describe("given the server could not confirm team membership in time", () => {
    /** @scenario "A membership check that does not answer in time asks the person to stop again" */
    it("shows why, puts the turn back to active and leaves Stop pressable", async () => {
      startStoppedTurn();
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream: async () => {},
          applyHistory: () => undefined,
        }),
      );
      const refusal = {
        data: {
          error: { code: "langy_team_check_timed_out", httpStatus: 503, retryable: true },
        },
      };

      act(() => result.current());
      expect(useLangyStore.getState().turnPhase).toBe("stopping");
      await act(async () => {
        stopAnswer.reject(refusal);
        await Promise.resolve();
      });

      const after = useLangyStore.getState();
      expect(after.turnPhase).toBe("active");
      expect(after.activeTurnId).toBe("turn-1");
      expect(showErrorToast).toHaveBeenCalledWith({ error: refusal });

      act(() => result.current());
      expect(useLangyStore.getState().turnPhase).toBe("stopping");
      expect(stopTurn).toHaveBeenCalledTimes(2);
    });

    /** @scenario "A membership check that does not answer in time asks the person to stop again" */
    it("reattaches the presser's tab to the still-running answer", async () => {
      startStoppedTurn();
      const resumeStream = vi.fn(async () => {});
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream,
          applyHistory: () => undefined,
        }),
      );

      act(() => result.current());
      expect(resumeStream).not.toHaveBeenCalled();
      await refuseStop(timedOut);

      expect(resumeStream).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A timed-out Stop keeps the earlier answer on a tab not yet showing the turn" */
    it("leaves an adopted turn that attached during the check to its own stream", async () => {
      startStoppedTurn();
      const resumeStream = vi.fn(async () => {});
      const resumedTurnIdRef = { current: null as string | null };
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: null },
          resumedTurnIdRef,
          resumeStream,
          applyHistory: () => undefined,
        }),
      );

      act(() => result.current());
      // The transcript lands and the adopted-turn resume attaches before the refusal.
      resumedTurnIdRef.current = "turn-1";
      await refuseStop(timedOut);

      expect(resumeStream).not.toHaveBeenCalled();
    });

    /** @scenario "A membership check that does not answer in time asks the person to stop again" */
    it("reattaches a tab that had already picked up the turn, once", async () => {
      startStoppedTurn();
      const resumeStream = vi.fn(async () => {});
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: null },
          resumedTurnIdRef: { current: "turn-1" },
          resumeStream,
          applyHistory: () => undefined,
        }),
      );

      act(() => result.current());
      await refuseStop(timedOut);

      expect(resumeStream).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A timed-out Stop keeps the earlier answer on a tab not yet showing the turn" */
    it("keeps the earlier answer when the adopted turn is not on screen yet, then picks it up", async () => {
      startStoppedTurn();
      // The opened conversation's history has loaded, as the panel's history sync marks it.
      useLangyStore.getState().consumeHistoryLoad();
      const reconnectToStream = vi.fn(async () => replayFromTurnStart());
      const transport = { sendMessages: async () => replayFromTurnStart(), reconnectToStream };
      const dispatchedTurnIdRef = { current: null as string | null };
      const resumedTurnIdRef = { current: null as string | null };
      const { result } = renderHook(() => {
        const engine = useLangyChatEngine({ transport: transport as never });
        const handleStop = useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: engine.stop,
          dispatchedTurnIdRef,
          resumedTurnIdRef,
          resumeStream: engine.resumeStream,
          applyHistory: engine.applyHistoryToEngine,
        });
        useLangyAdoptedTurnResume({
          dispatchedTurnIdRef,
          resumedTurnIdRef,
          foldInFlightTurnId: "turn-1",
          historyMessageCount: engine.messages.length,
          isFetchingHistory: false,
          refetchHistory: () => undefined,
          isBusy: engine.status === "submitted" || engine.status === "streaming",
          engineMessages: engine.messages,
          resumeStream: engine.resumeStream,
        });
        return { engine, handleStop };
      });
      // The previous turn, finished; the adopted turn's own message is still on its way.
      act(() =>
        result.current.engine.applyHistoryToEngine([
          {
            id: "user-0",
            role: "user",
            parts: [{ type: "text", text: "Hi" }],
            createdAtMs: 0,
            author: null,
          },
          {
            id: "earlier",
            role: "assistant",
            parts: [{ type: "text", text: "Earlier answer" }],
            createdAtMs: 0,
            author: null,
          },
        ]),
      );

      act(() => result.current.handleStop());
      await refuseStop(timedOut);

      expect(result.current.engine.messages.map((m) => m.id)).toEqual(["user-0", "earlier"]);
      expect(reconnectToStream).not.toHaveBeenCalled();
      expect(resumedTurnIdRef.current).toBeNull();

      // The adopted turn's own message lands, as for any tab not showing the turn yet.
      act(() =>
        result.current.engine.applyHistoryToEngine([
          {
            id: "user-0",
            role: "user",
            parts: [{ type: "text", text: "Hi" }],
            createdAtMs: 0,
            author: null,
          },
          {
            id: "earlier",
            role: "assistant",
            parts: [{ type: "text", text: "Earlier answer" }],
            createdAtMs: 0,
            author: null,
          },
          {
            id: "user-1",
            role: "user",
            parts: [{ type: "text", text: "And now?" }],
            createdAtMs: 0,
            author: null,
          },
        ]),
      );

      await waitFor(() => expect(reconnectToStream).toHaveBeenCalledTimes(1));
      expect(resumedTurnIdRef.current).toBe("turn-1");
      await waitFor(() =>
        expect(result.current.engine.messages.at(-1)?.parts).toContainEqual(
          expect.objectContaining({ type: "text", text: "Hello world" }),
        ),
      );
      expect(result.current.engine.messages.slice(0, 3).map((m) => m.id)).toEqual([
        "user-0",
        "earlier",
        "user-1",
      ]);
    });

    /** @scenario "A turn that finishes while Stop waits on the membership check shows its whole answer" */
    it("shows the finished answer from the record instead of reattaching to the ended turn", async () => {
      startStoppedTurn();
      const reconnectToStream = vi.fn(async () => null);
      const transport = { sendMessages: async () => replayFromTurnStart(), reconnectToStream };
      const { result } = renderHook(() => {
        const engine = useLangyChatEngine({ transport: transport as never });
        const handleStop = useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: engine.stop,
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream: engine.resumeStream,
          applyHistory: engine.applyHistoryToEngine,
        });
        return { engine, handleStop };
      });
      // What the presser saw before the local abort cut the stream.
      act(() =>
        result.current.engine.applyHistoryToEngine([
          {
            id: "user-1",
            role: "user",
            parts: [{ type: "text", text: "Hi" }],
            createdAtMs: 0,
            author: null,
          },
          {
            id: "partial",
            role: "assistant",
            parts: [{ type: "text", text: "Hello " }],
            createdAtMs: 0,
            author: null,
          },
        ]),
      );
      // The turn finished on the server while the membership check ran.
      fetchMessages.mockResolvedValue({
        messages: [
          {
            id: "user-1",
            role: "user",
            parts: [{ type: "text", text: "Hi" }],
            createdAtMs: 0,
            author: null,
          },
          {
            id: "answer",
            role: "assistant",
            parts: [{ type: "text", text: "Hello world" }],
            createdAtMs: 0,
            author: null,
          },
        ],
        isTurnInFlight: false,
        inFlightTurnId: null,
      });
      const replyText = () =>
        (result.current.engine.messages.at(-1)?.parts ?? [])
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("");

      act(() => result.current.handleStop());
      await refuseStop(timedOut);

      // The engine throttles re-renders, so the stored answer lands one throttle window later.
      await waitFor(() => expect(replyText()).toBe("Hello world"));
      expect(reconnectToStream).not.toHaveBeenCalled();
      expect(useLangyStore.getState().turnPhase).toBe("idle");
      expect(showErrorToast).toHaveBeenCalledWith({ error: timedOut });
    });

    /** @scenario "A membership check that does not answer in time asks the person to stop again" */
    it("shows the answer written so far once after reattaching, not twice", async () => {
      startStoppedTurn();
      const transport = {
        sendMessages: async () => replayFromTurnStart(),
        reconnectToStream: async () => replayFromTurnStart(),
      };
      const { result } = renderHook(() => {
        const engine = useLangyChatEngine({ transport: transport as never });
        const handleStop = useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: engine.stop,
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream: engine.resumeStream,
          applyHistory: engine.applyHistoryToEngine,
        });
        return { engine, handleStop };
      });
      // What the presser saw before the local abort cut the stream.
      act(() =>
        result.current.engine.applyHistoryToEngine([
          {
            id: "user-1",
            role: "user",
            parts: [{ type: "text", text: "Hi" }],
            createdAtMs: 0,
            author: null,
          },
          {
            id: "partial",
            role: "assistant",
            parts: [{ type: "text", text: "Hello " }],
            createdAtMs: 0,
            author: null,
          },
        ]),
      );
      const replyText = () =>
        (result.current.engine.messages.at(-1)?.parts ?? [])
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("");

      act(() => result.current.handleStop());
      await refuseStop(timedOut);

      await waitFor(() => expect(replyText()).toContain("world"));
      expect(result.current.engine.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(replyText()).toBe("Hello world");
    });

    describe("when the tab has moved on to another turn before the refusal arrives", () => {
      it("does not reattach to the stopped turn", async () => {
        startStoppedTurn();
        const resumeStream = vi.fn(async () => {});
        const { result } = renderHook(() =>
          useLangyPanelStop({
            projectId: "proj-1",
            foldInFlightTurnId: null,
            stop: async () => {},
            dispatchedTurnIdRef: { current: "turn-1" },
            resumedTurnIdRef: { current: null },
            resumeStream,
            applyHistory: () => undefined,
          }),
        );

        act(() => result.current());
        const store = useLangyStore.getState();
        store.settleTurn("turn-1");
        store.beginTurn({ conversationId: "conv-1", turnId: "turn-2" });
        await refuseStop(timedOut);

        expect(useLangyStore.getState().activeTurnId).toBe("turn-2");
        expect(resumeStream).not.toHaveBeenCalled();
      });
    });
  });

  describe("given the stop is refused for a reason other than a timed-out check", () => {
    /** @scenario "A Stop that is refused keeps the answer arriving live for the person who pressed it" */
    it("hands the control back and reattaches to the still-running answer", async () => {
      startStoppedTurn();
      const resumeStream = vi.fn(async () => {});
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream,
          applyHistory: () => undefined,
        }),
      );

      act(() => result.current());
      await refuseStop(new Error("network down"));

      expect(useLangyStore.getState().turnPhase).toBe("active");
      expect(resumeStream).toHaveBeenCalledTimes(1);
      expect(showErrorToast).not.toHaveBeenCalled();
    });

    /** @scenario "A Stop that is refused keeps the answer arriving live for the person who pressed it" */
    it("reattaches once even when the record cannot be read either", async () => {
      startStoppedTurn();
      fetchMessages.mockRejectedValue(new Error("network down"));
      const resumeStream = vi.fn(async () => {});
      const { result } = renderHook(() =>
        useLangyPanelStop({
          projectId: "proj-1",
          foldInFlightTurnId: null,
          stop: async () => {},
          dispatchedTurnIdRef: { current: "turn-1" },
          resumedTurnIdRef: { current: null },
          resumeStream,
          applyHistory: () => undefined,
        }),
      );

      act(() => result.current());
      await refuseStop(new Error("network down"));

      expect(resumeStream).toHaveBeenCalledTimes(1);
    });
  });
});

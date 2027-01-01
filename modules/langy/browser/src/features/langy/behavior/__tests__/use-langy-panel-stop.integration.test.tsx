/**
 * @vitest-environment jsdom
 *
 * A late stop answer settles only the turn it stopped, never one the tab moved on to.
 * @see specs/langy/langy-stop-and-resume.feature
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stopAnswer: { resolve: () => void } = { resolve: () => undefined };
/** Every stop the panel sent, as the server received it. */
const stopsSent: { projectId: string; conversationId: string; turnId: string }[] = [];
const invalidateMessages = vi.fn();

vi.mock("../../../../behavior/langy-api.ts", () => ({
  api: {
    useUtils: () => ({ langy: { messages: { invalidate: invalidateMessages } } }),
    langy: {
      stopTurn: {
        useMutation: () => ({
          mutateAsync: (input: { projectId: string; conversationId: string; turnId: string }) => {
            stopsSent.push(input);
            return new Promise<{ stopped: boolean }>((resolve) => {
              stopAnswer.resolve = () => resolve({ stopped: true });
            });
          },
        }),
      },
    },
  },
}));

const { useLangyStore } = await import("../../../../behavior/langy.store.ts");
const { useLangyPanelStop } = await import("../panel/use-langy-panel-stop.ts");

/** The open conversation's record has not been read, so it names no turn. */
const NOTHING_READ = { readConversationId: null, isTurnInFlight: false, inFlightTurnId: null };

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
    stopsSent.length = 0;
  });
  afterEach(() => useLangyStore.getState().resetForScope({}));

  describe("given the stop answers while the tab still holds the stopped turn", () => {
    /** @scenario A confirmed stop hands the composer back even when no update reaches the tab */
    it("settles it to idle and clears its live lines", async () => {
      startStoppedTurn();
      const { result } = renderHook(() =>
        useLangyPanelStop({ projectId: "proj-1", fold: NOTHING_READ, stop: async () => {} }),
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
        useLangyPanelStop({ projectId: "proj-1", fold: NOTHING_READ, stop: async () => {} }),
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
        useLangyPanelStop({ projectId: "proj-1", fold: NOTHING_READ, stop: async () => {} }),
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

  describe("given a left first send's Stop failed in one project and the panel now names another", () => {
    it("sends that Stop again to the project it was first sent from", async () => {
      startStoppedTurn();
      useLangyStore.setState({
        leftTurnToStop: {
          conversationId: "conv-team",
          turnId: "turn-team",
          projectId: "proj-1",
          failed: true,
        },
      });
      const { result } = renderHook(() =>
        useLangyPanelStop({ projectId: "proj-2", fold: NOTHING_READ, stop: async () => {} }),
      );

      act(() => result.current());

      expect(stopsSent).toContainEqual({
        projectId: "proj-1",
        conversationId: "conv-team",
        turnId: "turn-team",
      });
    });
  });
});

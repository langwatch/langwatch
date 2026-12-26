/**
 * @vitest-environment jsdom
 *
 * What a failed turn gives back: everything its send carried, or only what the panel's own
 * retry will not send again.
 * @see modules/langy/specs/langy-queue-while-busy.feature
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../behavior/langy-api.ts", () => {
  const utils = { langy: { messages: { invalidate: vi.fn() } } };
  return { api: { useUtils: () => utils } };
});
vi.mock("@langwatch/browser-host/use-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { useLangyTurnFailure } = await import("../panel/use-langy-turn-failure.ts");

const failure = (code: string) => new Error(JSON.stringify({ code, httpStatus: 503 }));

function renderFailure(code: string) {
  const restoreDraftOnFailure = vi.fn();
  const retryEngineTurn = vi.fn();
  const messages = [{ id: "m1", role: "user" as const, parts: [] }];
  const hook = renderHook(
    ({ error }: { error: Error }) =>
      useLangyTurnFailure({
        error,
        isBusy: false,
        turnActive: false,
        durableLastError: null,
        messages,
        retryEngineTurn,
        restoreDraftOnFailure,
      }),
    { initialProps: { error: failure(code) } },
  );
  const waitForRetry = () =>
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
  const failAgain = () => hook.rerender({ error: failure(code) });
  return { restoreDraftOnFailure, retryEngineTurn, waitForRetry, failAgain };
}

describe("useLangyTurnFailure", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("given a failure the panel retries itself", () => {
    /** @scenario "A click whose follow-up is refused waits for Send now" */
    it("keeps the clicks for the retry, and gives them back once the retries run out", () => {
      const { restoreDraftOnFailure, retryEngineTurn, waitForRetry, failAgain } =
        renderFailure("langy_worker_restarting");

      expect(restoreDraftOnFailure.mock.calls).toEqual([[{ willRetry: true }]]);

      for (let attempt = 1; attempt <= 10; attempt++) {
        waitForRetry();
        if (retryEngineTurn.mock.calls.length < attempt) break;
        failAgain();
      }

      const retries = retryEngineTurn.mock.calls.length;
      expect(retries).toBeGreaterThan(0);
      expect(restoreDraftOnFailure.mock.calls).toEqual([
        ...Array.from({ length: retries }, () => [{ willRetry: true }]),
        [{ willRetry: false }],
      ]);
    });
  });

  describe("given a failure nothing retries", () => {
    /** @scenario "A click whose follow-up is refused waits for Send now" */
    it.each(["langy_worker_stopped", "langy_agent_session_lost", "langy_turn_in_progress"])(
      "gives the clicks back at once for %s",
      (code) => {
        const { restoreDraftOnFailure, retryEngineTurn, waitForRetry } = renderFailure(code);
        waitForRetry();

        expect(restoreDraftOnFailure.mock.calls).toEqual([[{ willRetry: false }]]);
        expect(retryEngineTurn).not.toHaveBeenCalled();
      },
    );
  });
});

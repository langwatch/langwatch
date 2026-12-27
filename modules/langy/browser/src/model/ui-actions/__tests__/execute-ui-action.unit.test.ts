/**
 * The panel-side orchestration for a dispatched UI action (specs/langy/langy-ui-actions.feature):
 * dedup before claim, no claim without a handler, schema re-parse before the handler, and a
 * completion for every executed or failed run.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { executeUiAction } from "../execute-ui-action.ts";
import type { LangyUiActionHandlers } from "../langy-ui-action-types.ts";

const ENTRY = {
  actionId: "a1",
  kind: "workbench.duplicateTarget",
  payload: { targetId: "t1" },
};

function makeHandlers(
  run: (payload: never) => unknown = () => ({ targetId: "t2" }),
): LangyUiActionHandlers {
  return {
    "workbench.duplicateTarget": {
      payloadSchema: z.object({ targetId: z.string() }),
      run,
    },
  };
}

function makeLegs() {
  return {
    claim: vi.fn(async () => ({ isClaimed: true })),
    complete: vi.fn(async () => ({ isAccepted: true })),
  };
}

describe("executeUiAction", () => {
  describe("when the same entry arrives twice", () => {
    /** @scenario A replayed stream entry executes the action only once */
    it("executes once and drops the replay before claiming", async () => {
      const seen = new Set<string>();
      const legs = makeLegs();
      const args = {
        entry: ENTRY,
        turnId: "turn-1",
        seen,
        getHandlers: () => makeHandlers(),
        ...legs,
      };

      expect(await executeUiAction(args)).toBe("executed");
      expect(await executeUiAction(args)).toBe("duplicate");
      expect(legs.claim).toHaveBeenCalledTimes(1);
      expect(legs.complete).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the page has no handler for the kind", () => {
    /** @scenario A page without a handler leaves the action unclaimed */
    it("does not claim, so the server can fall back", async () => {
      const legs = makeLegs();

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => ({}),
        ...legs,
      });

      expect(outcome).toBe("no-handler");
      expect(legs.claim).not.toHaveBeenCalled();
    });
  });

  describe("when the browser is on the owning page and its handlers have not registered yet", () => {
    // specs/langy/langy-ui-actions.feature, "An action that arrives while its
    // page is still mounting is held for that page" — scenario lines requested
    // of the coordinator; the binding lands with them.
    /** @scenario "An action that arrives while its page is still mounting is held for that page" */
    it("claims at once and runs the handler as soon as the page registers it", async () => {
      const legs = makeLegs();
      const run = vi.fn(() => ({ targetId: "t2" }));
      let registered: LangyUiActionHandlers = {};
      let polls = 0;

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => registered,
        isPageArriving: () => true,
        sleep: async () => {
          polls += 1;
          if (polls === 3) registered = makeHandlers(run as never);
        },
        ...legs,
      });

      expect(outcome).toBe("executed");
      expect(legs.claim).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledTimes(1);
      expect(legs.complete).toHaveBeenCalledWith({
        actionId: "a1",
        ok: true,
        result: { targetId: "t2" },
      });
    });

    // specs/langy/langy-ui-actions.feature, "A page that never finishes
    // mounting reports it instead of leaving the agent waiting".
    /** @scenario "A page that never finishes mounting reports it instead of leaving the agent waiting" */
    it("completes as failed with the page-not-ready code when the hold runs out", async () => {
      const legs = makeLegs();

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => ({}),
        isPageArriving: () => true,
        holdMs: 200,
        sleep: async () => undefined,
        ...legs,
      });

      expect(outcome).toBe("handler-failed");
      expect(legs.complete).toHaveBeenCalledWith({
        actionId: "a1",
        ok: false,
        errorCode: "langy_ui_page_not_ready",
      });
    });
  });

  describe("when another tab won the claim", () => {
    it("drops without running the handler", async () => {
      const run = vi.fn();
      const legs = makeLegs();
      legs.claim.mockResolvedValue({ isClaimed: false });

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => makeHandlers(run as never),
        ...legs,
      });

      expect(outcome).toBe("not-claimed");
      expect(run).not.toHaveBeenCalled();
      expect(legs.complete).not.toHaveBeenCalled();
    });
  });

  describe("when the answer to the claim is lost", () => {
    const lost = new TypeError("Failed to fetch");
    const callOf = (legs: ReturnType<typeof makeLegs>, run: () => unknown) => ({
      entry: ENTRY,
      turnId: "turn-1",
      seen: new Set<string>(),
      getHandlers: () => makeHandlers(run as never),
      sleep: async () => undefined,
      ...legs,
    });

    /** @scenario "A claim whose answer is lost is asked once more" */
    it("asks again as the same attempt and runs the handler once", async () => {
      const run = vi.fn(() => ({ targetId: "t2" }));
      const legs = makeLegs();
      legs.claim.mockRejectedValueOnce(lost);

      expect(await executeUiAction(callOf(legs, run))).toBe("executed");
      expect(legs.claim).toHaveBeenCalledTimes(2);
      const [[first], [second]] = legs.claim.mock.calls as unknown[][];
      expect(first).toEqual({ actionId: "a1", attemptId: expect.any(String) });
      expect(second).toEqual(first);
      expect(run).toHaveBeenCalledTimes(1);
      expect(legs.complete).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A page whose claim is lost twice does nothing" */
    it("gives up after the second lost answer without running the handler", async () => {
      const run = vi.fn();
      const legs = makeLegs();
      legs.claim.mockRejectedValue(lost);

      await expect(executeUiAction(callOf(legs, run))).rejects.toBe(lost);
      expect(legs.claim).toHaveBeenCalledTimes(2);
      expect(run).not.toHaveBeenCalled();
      expect(legs.complete).not.toHaveBeenCalled();
    });
  });

  describe("when the payload fails the page's own schema", () => {
    it("completes with the payload-invalid code and never runs the handler", async () => {
      const run = vi.fn();
      const legs = makeLegs();

      const outcome = await executeUiAction({
        entry: { ...ENTRY, payload: { targetId: 7 } },
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => makeHandlers(run as never),
        ...legs,
      });

      expect(outcome).toBe("handler-failed");
      expect(run).not.toHaveBeenCalled();
      expect(legs.complete).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: false,
          errorCode: "langy_ui_payload_invalid",
        }),
      );
    });
  });

  describe("when the handler runs", () => {
    it("completes with the handler's result", async () => {
      const legs = makeLegs();

      await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => makeHandlers(),
        ...legs,
      });

      expect(legs.complete).toHaveBeenCalledWith(
        expect.objectContaining({ ok: true, result: { targetId: "t2" } }),
      );
    });

    it("tells the handler when the action arrived, before its claim was answered", async () => {
      const legs = makeLegs();
      const run = vi.fn(() => ({ targetId: "t2" }));
      const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
      legs.claim.mockImplementation(async () => {
        clock.mockReturnValue(5_000);
        return { isClaimed: true };
      });

      await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => makeHandlers(run),
        ...legs,
      });
      clock.mockRestore();

      expect(run).toHaveBeenCalledWith(expect.anything(), { arrivedAt: 1_000 });
    });

    /** @scenario A browser handler failure reaches the agent as langy_ui_handler_failed and the user as a toast */
    it("completes a typed failure with the handler's own code and tells the user", async () => {
      const legs = makeLegs();
      const onHandlerError = vi.fn();
      const failure = Object.assign(new Error("no such target"), {
        code: "target_not_found",
      });

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () =>
          makeHandlers(() => {
            throw failure;
          }),
        ...legs,
        onHandlerError,
      });

      expect(outcome).toBe("handler-failed");
      expect(legs.complete).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, errorCode: "target_not_found" }),
      );
      expect(onHandlerError).toHaveBeenCalledWith({
        kind: ENTRY.kind,
        message: "no such target",
        error: expect.anything(),
      });
    });
  });

  describe("when the handler succeeded but the completion call fails", () => {
    it("does not report it as a handler failure", async () => {
      const legs = makeLegs();
      const onHandlerError = vi.fn();
      legs.complete.mockRejectedValue(new Error("network down"));

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => makeHandlers(),
        ...legs,
        onHandlerError,
      });

      // The page applied the change, so the only thing lost is the report.
      expect(outcome).toBe("completion-failed");
      expect(legs.complete).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
      expect(onHandlerError).not.toHaveBeenCalled();
    });
  });

  describe("when the server refuses the completion instead of throwing", () => {
    it("reports the completion as failed, not as executed", async () => {
      const legs = makeLegs();
      const onHandlerError = vi.fn();
      // The pending action, the claimant or the turn no longer match, so the
      // server drops the report. The agent gets no terminal result from it.
      legs.complete.mockResolvedValue({ isAccepted: false });

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () => makeHandlers(),
        ...legs,
        onHandlerError,
      });

      expect(outcome).toBe("completion-failed");
      expect(onHandlerError).not.toHaveBeenCalled();
    });
  });

  describe("when the handler failed and its completion call fails too", () => {
    it("still tells the user, and reports the handler failure", async () => {
      const legs = makeLegs();
      const onHandlerError = vi.fn();
      legs.complete.mockRejectedValue(new Error("network down"));

      const outcome = await executeUiAction({
        entry: ENTRY,
        turnId: "turn-1",
        seen: new Set(),
        getHandlers: () =>
          makeHandlers(() => {
            throw new Error("no such target");
          }),
        ...legs,
        onHandlerError,
      });

      expect(outcome).toBe("handler-failed");
      expect(onHandlerError).toHaveBeenCalledWith({
        kind: ENTRY.kind,
        message: "no such target",
        error: expect.anything(),
      });
    });
  });
});

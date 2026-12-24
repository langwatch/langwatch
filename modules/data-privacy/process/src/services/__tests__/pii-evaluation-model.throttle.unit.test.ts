/**
 * @vitest-environment node
 * Evaluator checks on a PII model that has no room (ADR-213): they wait and are sent again until
 * their caller's deadline, and the wait says nothing to their breakers.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setup } from "./pii-redaction-model.split-setup.fixture.ts";
import { type FakeTurn, filler } from "./pii-redaction-split.fixture.ts";

const SHORT = filler(900);
/** Ten pieces, one of which holds the marked word. */
const LONG = `${filler(4_500)} zebra ${filler(3_400, 5_000)}`;

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The turns in order for the calls that hold `word`, then answers; and when each was sent. */
function scripted({ word, turns }: { word: string; turns: FakeTurn[] }) {
  const sentAtMs: number[] = [];
  const turnOf = (texts: readonly string[]): FakeTurn => {
    if (!texts.join("").includes(word)) return "answer";
    sentAtMs.push(Date.now());
    return turns.shift() ?? "answer";
  };
  return { sentAtMs, turnOf };
}

const throttles = (times: number): FakeTurn[] => Array.from({ length: times }, () => "throttle");

describe("given a model that throttles a check of one call", () => {
  describe("when it has room after six throttles", () => {
    /** @scenario "A throttled check waits for room and is sent again until the model answers" */
    it("waits 250 ms, doubling to 4 s, and answers, billed once", async () => {
      const { sentAtMs, turnOf } = scripted({ word: "", turns: throttles(6) });
      const process = setup({ singleTurnOf: turnOf });

      const checking = process.evaluate(SHORT);
      await vi.advanceTimersByTimeAsync(11_750);

      expect((await checking).kind).toBe("answered");
      expect(sentAtMs).toEqual([0, 250, 750, 1_750, 3_750, 7_750, 11_750]);
      expect(process.priced).toHaveLength(1);
    });
  });

  describe("when the jitter is half", () => {
    /** @scenario "A throttled check waits for room and is sent again until the model answers" */
    it("waits half as long again", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      const { sentAtMs, turnOf } = scripted({ word: "", turns: throttles(2) });
      const process = setup({ singleTurnOf: turnOf });

      const checking = process.evaluate(SHORT);
      await vi.advanceTimersByTimeAsync(1_125);

      expect((await checking).kind).toBe("answered");
      expect(sentAtMs).toEqual([0, 375, 1_125]);
    });
  });
});

describe("given a model that throttles one piece of a cut check", () => {
  describe("when it has room after four throttles and a refusal", () => {
    /** @scenario "A throttled piece of a long check waits for room and uses up none of its tries" */
    it("sends only that piece again after its waits, and answers", async () => {
      const { sentAtMs, turnOf } = scripted({
        word: "zebra",
        turns: [...throttles(4), "refuse"],
      });
      const process = setup({ checkTurnOf: turnOf });

      const checking = process.evaluate(LONG);
      await vi.advanceTimersByTimeAsync(3_750);

      expect((await checking).kind).toBe("answered");
      // The refusal uses up a try, so its retry goes at once.
      expect(sentAtMs).toEqual([0, 250, 750, 1_750, 3_750, 3_750]);
      expect(process.checkModel.calls).toHaveLength(15);
      expect(process.priced).toHaveLength(1);
    });
  });
});

describe("given a model that throttles every call", () => {
  describe.each([
    ["of one call", SHORT],
    ["cut into pieces", LONG],
  ])("when the caller of a check %s waits 15 seconds", (_what, text) => {
    /** @scenario "A check still throttled at its caller's deadline fails as a timeout" */
    /** @scenario "Throttles never open the breakers of checks" */
    it("fails as a timeout by then, sends nothing after it, and the next check calls the model", async () => {
      let turn: FakeTurn = "throttle";
      const process = setup({ singleTurnOf: () => turn, checkTurnOf: () => turn });
      const deadline = new AbortController();
      setTimeout(() => deadline.abort(), 15_000);
      let endedAtMs = -1;

      const checking = process
        .evaluate(text, { signal: deadline.signal })
        .finally(() => (endedAtMs = Date.now()));
      await vi.advanceTimersByTimeAsync(15_000);
      const sent = process.contexts.length;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await checking).toEqual({ kind: "failed", reason: "timeout" });
      expect(endedAtMs).toBe(15_000);
      expect(process.contexts).toHaveLength(sent);
      expect(process.priced).toEqual([]);
      expect(process.presidioCalls()).toEqual([]);

      turn = "answer";
      expect((await process.evaluate(text)).kind).toBe("answered");
    });
  });

  describe("when a second cut check starts while the first still waits", () => {
    /** @scenario "Throttles never open the breakers of checks" */
    it("sends its pieces, after more than eight throttles in a row", async () => {
      let turn: FakeTurn = "throttle";
      const process = setup({ checkTurnOf: () => turn });
      const first = process.evaluate(LONG);
      await vi.advanceTimersByTimeAsync(300);
      expect(process.checkModel.calls).toHaveLength(20);

      turn = "answer";
      expect((await process.evaluate(LONG)).kind).toBe("answered");
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await first).kind).toBe("answered");
    });
  });
});

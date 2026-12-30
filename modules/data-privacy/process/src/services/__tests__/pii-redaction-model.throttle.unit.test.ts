/**
 * @vitest-environment node
 * Short batches a full model throttles: they wait and are sent again, under the single breaker.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_TIMEOUT_MS,
  SINGLE_CALL_RULES,
} from "../../rules/pii-redaction-model.rules.ts";
import { PRESIDIO_MASK, presidioAnswer, setup } from "./pii-redaction-model.split-setup.fixture.ts";
import type { FakeTurn } from "./pii-redaction-split.fixture.ts";

const PLANTED = [{ value: "Ana", entity: "PERSON", score: 0.9 }];
const MASKED = ["call [PERSON]"];
/** One batch's waits in all, with a first wait's worth to spare. */
const PAST_EVERY_WAIT_MS = 2 * 60_000 + 2_000;

let jitter: number;
/** When each single call was sent, on the fake clock. */
let sentAt: number[];

beforeEach(() => {
  vi.useFakeTimers();
  jitter = 0;
  sentAt = [];
  vi.spyOn(Math, "random").mockImplementation(() => jitter);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A process whose short batches the model meets as `turns` says, then as `rest` says. */
function processOver(turns: FakeTurn[], rest: () => FakeTurn = () => "answer") {
  const left = [...turns];
  const process = setup({
    planted: PLANTED,
    singleTurnOf: () => {
      sentAt.push(Date.now());
      return left.shift() ?? rest();
    },
  });
  for (let batch = 0; batch < 20; batch++) process.presidio.answerWith(presidioAnswer(1));
  return { ...process, clearShort: () => process.clear(["call Ana"]) };
}

/**
 * Two batches whose one try times out, neither retried: the next timeout opens the breaker. The
 * clock of sends starts again after them.
 */
async function timeOutTwice(process: ReturnType<typeof processOver>) {
  for (const timedOut of [process.clearShort(), process.clearShort()]) {
    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
    await timedOut;
  }
  sentAt = [];
}

/** What a hold turn needs first to be retried: the two timeouts before the one that opens it. */
const primedFor = (turn: "fail" | "hold"): FakeTurn[] => (turn === "hold" ? ["hold", "hold"] : []);

/** The time between one send and the next. */
const waitsBetween = () => sentAt.slice(1).map((at, index) => at - (sentAt[index] ?? 0));

describe("given a short batch and a full model", () => {
  describe("when the model throttles it seven times and then has room", () => {
    /** @scenario "A throttled short batch waits and is sent again until the model answers it" */
    it.each([
      { draw: 0, waits: [1, 2, 4, 8, 15, 15, 15] },
      { draw: 0.5, waits: [1.5, 3, 6, 12, 22.5, 22.5, 22.5] },
    ])("waits $waits seconds and is answered by the model", async ({ draw, waits }) => {
      jitter = draw;
      const process = processOver([...Array<FakeTurn>(7).fill("throttle"), { slowMs: 3_000 }]);

      const cleared = process.clearShort();
      await vi.advanceTimersByTimeAsync(PAST_EVERY_WAIT_MS);

      await expect(cleared).resolves.toEqual(MASKED);
      expect(waitsBetween()).toEqual(waits.map((seconds) => seconds * 1_000));
      expect(process.presidioCalls()).toEqual([]);
      expect(process.fallbacks).toEqual([]);
    });

    /** @scenario "A throttled short batch waits and is sent again until the model answers it" */
    it("is priced once on the answered call's duration, its line counting the waits", async () => {
      const process = processOver(["throttle", "throttle", { slowMs: 3_000 }]);

      const cleared = process.clearShort();
      await vi.advanceTimersByTimeAsync(PAST_EVERY_WAIT_MS);
      await cleared;

      const unthrottled = processOver([{ slowMs: 3_000 }]);
      const alone = unthrottled.clearShort();
      await vi.advanceTimersByTimeAsync(3_000);
      await alone;
      expect(process.priced).toHaveLength(1);
      expect(process.priced[0]?.costNanoUsd).toBe(unthrottled.priced[0]?.costNanoUsd);
      expect(process.usage).toHaveLength(1);
      expect(process.usage[0]).toMatchObject({ outcome: "ok", retried: true, durationMs: 6_000 });
      expect(process.usage[0]).not.toHaveProperty("retryOutcome");
      expect(process.pressure).toEqual(["retry", "retry", "retry_succeeded"]);
    });
  });

  describe("when another short batch arrives during its wait", () => {
    /** @scenario "A throttled short batch does not make the next one skip the model" */
    it("is sent to the model at once", async () => {
      const process = processOver(["throttle"]);

      const throttled = process.clearShort();
      await vi.advanceTimersByTimeAsync(500);
      await expect(process.clearShort()).resolves.toEqual(MASKED);

      expect(waitsBetween()).toEqual([500]);
      await vi.advanceTimersByTimeAsync(500);
      await expect(throttled).resolves.toEqual(MASKED);
      expect(process.fallbacks).toEqual([]);
    });
  });

  describe("when the model throttles every call", () => {
    /** @scenario "A short batch throttled for two minutes goes to the fallback as throttled" */
    it.each([0, 0.37, 0.999])(
      "goes to Presidio after two minutes of waits, with a jitter of %s",
      async (draw) => {
        jitter = draw;
        const process = processOver([], () => "throttle");
        const started = Date.now();
        let endedAfterMs = 0;

        const cleared = process
          .clearShort()
          .finally(() => void (endedAfterMs = Date.now() - started));
        await vi.advanceTimersByTimeAsync(PAST_EVERY_WAIT_MS);

        await expect(cleared).resolves.toEqual([PRESIDIO_MASK]);
        expect(endedAfterMs).toBe(SINGLE_CALL_RULES.redaction.throttleWaits.totalMs);
        expect(process.fallbacks).toEqual(["throttled"]);
        expect(process.usage[0]).toMatchObject({
          outcome: "throttled",
          errorName: "TooManyRequestsException",
          retried: true,
          retryOutcome: "throttled",
          durationMs: 120_000,
        });
        expect(process.pressure).toEqual(sentAt.slice(1).map(() => "retry"));
        expect(process.priced).toEqual([]);
      },
    );

    /** @scenario "A short batch throttled for two minutes goes to the fallback as throttled" */
    it("leaves the next batch on the model", async () => {
      let full = true;
      const process = processOver([], () => (full ? "throttle" : "answer"));
      const cleared = process.clearShort();
      await vi.advanceTimersByTimeAsync(PAST_EVERY_WAIT_MS);
      await cleared;

      full = false;

      await expect(process.clearShort()).resolves.toEqual(MASKED);
      expect(process.fallbacks).toEqual(["throttled"]);
    });
  });

  describe("when many batches are throttled together", () => {
    /** @scenario "Short batches throttled together are all answered once the model has room" */
    it("sends each again at its own moment and answers them all", async () => {
      let draws = 0;
      vi.spyOn(Math, "random").mockImplementation(() => (draws++ % 50) / 50);
      const process = processOver(Array<FakeTurn>(50).fill("throttle"));

      const batches = Array.from({ length: 50 }, () => process.clearShort());
      await vi.advanceTimersByTimeAsync(2_000);

      await expect(Promise.all(batches)).resolves.toEqual(batches.map(() => MASKED));
      expect(new Set(sentAt.slice(50)).size).toBe(50);
      expect(process.fallbacks).toEqual([]);
      expect(process.presidioCalls()).toEqual([]);
      expect(process.priced).toHaveLength(50);
    });
  });

  describe("when the send after the throttle fails for another reason", () => {
    /** @scenario "A failure after a throttle gets the one retry any batch gets" */
    it.each(["fail", "hold"] as const)("is tried once more after a %s turn", async (turn) => {
      const primed = primedFor(turn);
      const process = processOver([...primed, "throttle", turn]);
      if (primed.length > 0) await timeOutTwice(process);

      const cleared = process.clearShort();
      await vi.advanceTimersByTimeAsync(1_000 + PII_REDACTION_MODEL_TIMEOUT_MS);

      await expect(cleared).resolves.toEqual(MASKED);
      expect(sentAt).toHaveLength(3);
      expect(process.fallbacks).toEqual(primed.map(() => "timeout"));
    });

    /** @scenario "A failure after a throttle gets the one retry any batch gets" */
    it.each([
      { turn: "fail", retryOutcome: "error" },
      { turn: "hold", retryOutcome: "timeout" },
    ] as const)(
      "goes to Presidio after two $turn turns, as throttled",
      async ({ turn, retryOutcome }) => {
        const primed = primedFor(turn);
        const process = processOver([...primed, "throttle", turn, "throttle", turn]);
        if (primed.length > 0) await timeOutTwice(process);

        const cleared = process.clearShort();
        await vi.advanceTimersByTimeAsync(PAST_EVERY_WAIT_MS);

        await expect(cleared).resolves.toEqual([PRESIDIO_MASK]);
        expect(sentAt).toHaveLength(4);
        expect(process.fallbacks).toEqual([...primed.map(() => "timeout"), "throttled"]);
        expect(process.usage[primed.length]).toMatchObject({ retried: true, retryOutcome });
      },
    );
  });

  describe("when another batch times out and opens the breaker during its wait", () => {
    /** @scenario "A throttled short batch that finds the breaker open after its wait goes to the fallback" */
    it("is not sent again and goes to Presidio as throttled", async () => {
      const process = processOver(["hold", "hold", "hold", "throttle", "hold"]);
      await timeOutTwice(process);
      const timingOut = process.clearShort();
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS - 500);
      const throttled = process.clearShort();
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(throttled).resolves.toEqual([PRESIDIO_MASK]);
      expect(sentAt).toHaveLength(3);
      expect(process.fallbacks).toEqual(["timeout", "timeout", "throttled"]);
      expect(process.usage[2]).not.toHaveProperty("retried");

      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
      await timingOut;
      expect(process.fallbacks).toEqual(["timeout", "timeout", "throttled", "timeout"]);
    });
  });
});

describe("given a model skipped after a timeout", () => {
  /** Three timeouts in a row opened the breaker, its probe timed out too; its cool-down passed. */
  const afterCoolDown = async (turns: FakeTurn[]) => {
    const process = processOver(["hold", "hold", "hold", "hold", ...turns]);
    await timeOutTwice(process);
    const opening = process.clearShort();
    await vi.advanceTimersByTimeAsync(2 * PII_REDACTION_MODEL_TIMEOUT_MS);
    await opening;
    await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs);
    sentAt = [];
    return process;
  };

  describe("when the try after the cool-down is throttled", () => {
    /** @scenario "A throttle on the try after a cool-down neither closes the breaker nor starts a cool-down" */
    it("lets the next batch try alone, at once", async () => {
      const process = await afterCoolDown(["throttle", { slowMs: 400 }]);

      const throttled = process.clearShort();
      await vi.advanceTimersByTimeAsync(100);
      const next = process.clearShort();
      await vi.advanceTimersByTimeAsync(100);
      await expect(process.clearShort()).resolves.toEqual([PRESIDIO_MASK]);

      expect(sentAt).toHaveLength(2);
      expect(process.fallbacks).toEqual(["timeout", "timeout", "timeout", "breaker_open"]);
      await vi.advanceTimersByTimeAsync(800);
      await expect(next).resolves.toEqual(MASKED);
      await expect(throttled).resolves.toEqual(MASKED);
      expect(waitsBetween()).toEqual([100, 900]);
    });

    /** @scenario "A throttle on the try after a cool-down neither closes the breaker nor starts a cool-down" */
    it("asks again by itself only after each wait, and its answer closes the breaker", async () => {
      const process = await afterCoolDown(["throttle", "throttle", "throttle"]);

      const throttled = process.clearShort();
      await vi.advanceTimersByTimeAsync(7_000);

      await expect(throttled).resolves.toEqual(MASKED);
      expect(waitsBetween()).toEqual([1_000, 2_000, 4_000]);
      const together = [process.clearShort(), process.clearShort()];
      await expect(Promise.all(together)).resolves.toEqual([MASKED, MASKED]);
      expect(process.fallbacks).toEqual(["timeout", "timeout", "timeout"]);
    });
  });
});

describe("given a short batch whose timeout, the third in a row, opened the breaker", () => {
  describe("when its retry is throttled and then answered", () => {
    /** @scenario "A throttle on the retry after a timeout keeps the cool-down as the timeout opened it" */
    it("stays the one try, and its answer closes the breaker", async () => {
      const process = processOver(["hold", "hold", "hold", "throttle", "throttle"]);
      await timeOutTwice(process);

      const timedOut = process.clearShort();
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS + 2_000);
      await expect(process.clearShort()).resolves.toEqual([PRESIDIO_MASK]);
      expect(sentAt).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(timedOut).resolves.toEqual(MASKED);
      await expect(process.clearShort()).resolves.toEqual(MASKED);
      expect(process.fallbacks).toEqual(["timeout", "timeout", "breaker_open"]);
    });
  });

  describe("when its retry is sent after its waits and runs past the cool-down", () => {
    /** @scenario "A throttle on the retry after a timeout keeps the cool-down as the timeout opened it" */
    it("lets no other batch try the model until that send ends", async () => {
      // Throttled six times, the retry is sent again 45 s after the timeout and never answers.
      const process = processOver([
        "hold",
        "hold",
        "hold",
        ...Array<FakeTurn>(6).fill("throttle"),
        "hold",
      ]);
      await timeOutTwice(process);

      const timedOut = process.clearShort();
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS + 45_000);
      expect(waitsBetween().at(-1)).toBe(15_000);
      const sends = sentAt.length;
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs - 45_000);

      await expect(process.clearShort()).resolves.toEqual([PRESIDIO_MASK]);
      expect(sentAt).toHaveLength(sends);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
      await expect(timedOut).resolves.toEqual([PRESIDIO_MASK]);
      await expect(process.clearShort()).resolves.toEqual([PRESIDIO_MASK]);
      expect(sentAt).toHaveLength(sends);
      expect(process.fallbacks).toEqual([
        "timeout",
        "timeout",
        "breaker_open",
        "timeout",
        "breaker_open",
      ]);
    });
  });

  describe("when its retry is throttled for as long as it waits", () => {
    /** @scenario "A throttle on the retry after a timeout keeps the cool-down as the timeout opened it" */
    it("does not extend the cool-down, which ends a minute after the timeout", async () => {
      jitter = 0.5;
      const process = processOver(["hold", "hold", "hold"], () => "throttle");
      await timeOutTwice(process);

      const timedOut = process.clearShort();
      await vi.advanceTimersByTimeAsync(
        PII_REDACTION_MODEL_TIMEOUT_MS + MODEL_CALL_RULES.single.coolDownMs - 1,
      );
      await expect(process.clearShort()).resolves.toEqual([PRESIDIO_MASK]);
      const sends = sentAt.length;
      await vi.advanceTimersByTimeAsync(1);

      // The cool-down is over while the retry still waits: the next batch tries the model.
      const next = process.clearShort();
      await vi.advanceTimersByTimeAsync(0);
      expect(sentAt).toHaveLength(sends + 1);
      await vi.advanceTimersByTimeAsync(PAST_EVERY_WAIT_MS);
      await expect(timedOut).resolves.toEqual([PRESIDIO_MASK]);
      await expect(next).resolves.toEqual([PRESIDIO_MASK]);
      expect(process.fallbacks).toEqual([
        "timeout",
        "timeout",
        "breaker_open",
        "timeout",
        "throttled",
      ]);
      expect(process.usage).toContainEqual(
        expect.objectContaining({ outcome: "timeout", retryOutcome: "throttled" }),
      );
    });
  });
});

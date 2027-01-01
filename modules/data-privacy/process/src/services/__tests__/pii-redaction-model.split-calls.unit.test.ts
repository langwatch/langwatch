/**
 * @vitest-environment node
 * How a split span's calls share the slots, are retried, and meet the breaker and the deadline.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import {
  flush,
  planSpanCalls,
  PRESIDIO_MASK,
  presidioAnswer,
  setup,
} from "./pii-redaction-model.split-setup.fixture.ts";
import { type FakeTurn, filler } from "./pii-redaction-split.fixture.ts";

const CALL_CAP_MS = 50_000;

const turnsOf = (turn: FakeTurn, count: number) => Array.from({ length: count }, () => turn);

/** Two split slots, both held by other work until `free` lets one go. */
function takenSlots() {
  const slots = new ConcurrencyLimiter({ maxConcurrent: 2, maxQueued: 100 });
  const holders: (() => void)[] = [];
  for (let slot = 0; slot < 2; slot++) {
    void slots.run({ task: () => new Promise<void>((done) => holders.push(done)) });
  }
  return { slots, free: () => holders.shift()?.() };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("given a split span whose piece fails", () => {
  describe("when a later try is answered", () => {
    /** @scenario "A failed piece is tried again on its own and the answered pieces are kept" */
    it.each(["fail", "refuse"] as const)(
      "sends only the piece that met %s again, twice if it must, and prices the span once",
      async (turn) => {
        const text = filler(9_000);
        const planned = planSpanCalls([text]).length;
        const { clear, presidioCalls, usage, priced, pressure, splitModel } = setup({
          slots: new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 }),
          turns: ["answer", turn, turn],
        });

        await clear([text]);

        expect(splitModel.calls).toHaveLength(planned + 2);
        const sent = splitModel.calls.map((call) => call.join());
        expect(new Set(sent).size).toBe(planned);
        expect(sent.filter((piece) => piece === sent[1])).toHaveLength(3);
        expect(presidioCalls()).toHaveLength(0);
        expect(usage.map((line) => [line.outcome, line.retried])).toEqual([["ok", true]]);
        expect(priced.map((fact) => fact.characters)).toEqual([9_000]);
        expect(pressure).toEqual(["retry", "retry", "retry_succeeded"]);
      },
    );

    /** @scenario "An aborted split call holds its slot until the model's own deadline has passed" */
    it("sends a timed-out piece again at once while its first slot stays taken to 60 seconds", async () => {
      const slots = new ConcurrencyLimiter({ maxConcurrent: 4, maxQueued: 100 });
      const { clear, splitModel, usage } = setup({ slots, turns: ["hold"] });

      const clearing = clear([filler(9_000)]);
      await vi.advanceTimersByTimeAsync(CALL_CAP_MS);
      await clearing;

      expect(splitModel.calls).toHaveLength(planSpanCalls([filler(9_000)]).length + 1);
      expect(usage.map((line) => [line.outcome, line.retried])).toEqual([["ok", true]]);
      expect(slots.stats().inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(slots.stats().inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(slots.stats().inFlight).toBe(0);
    });
  });

  describe("when its third try fails too", () => {
    /** @scenario "A piece that fails three times sends the whole span to the fallback and nothing is stored unmasked" */
    it("answers from Presidio at once while another call is still running", async () => {
      const { clear, presidio, splitModel, usage, priced } = setup({
        turns: ["hold", "refuse", "fail", "refuse"],
      });
      presidio.answerWith(presidioAnswer(1));

      expect(await clear([filler(12_000)])).toEqual([PRESIDIO_MASK]);

      expect(splitModel.inFlight()).toBe(1);
      expect(splitModel.calls).toHaveLength(4);
      expect(usage.map((line) => [line.outcome, line.detail, line.retryOutcome])).toEqual([
        ["error", "result_error", "error"],
      ]);
      splitModel.held[0]?.release();
      await flush();
      expect(splitModel.calls).toHaveLength(4);
      expect(priced).toHaveLength(0);
    });
  });
});

describe("given a split span whose piece a full model throttles", () => {
  const TEXT = filler(9_000);
  const PLANNED = planSpanCalls([TEXT]).length;

  /** One slot, so the second piece meets every turn after the first piece's answer. */
  const spanMeeting = (turns: FakeTurn[], rest: FakeTurn = "answer") => {
    const sentAt: number[] = [];
    const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 });
    const left: FakeTurn[] = ["answer", ...turns];
    const process = setup({
      slots,
      splitTurnOf: () => {
        sentAt.push(Date.now());
        return left.shift() ?? rest;
      },
    });
    process.presidio.answerWith(presidioAnswer(1));
    /** The waits between the second piece's sends. */
    const waits = () => sentAt.slice(2).map((at, index) => at - (sentAt[index + 1] ?? 0));
    return { ...process, slots, waits };
  };

  describe("when the model has room after seven throttles", () => {
    /** @scenario "A throttled piece waits for room and uses up none of its tries" */
    it.each([
      { draw: 0, waits: [1, 2, 4, 8, 15, 15, 15] },
      { draw: 0.5, waits: [1.5, 3, 6, 12, 22.5, 22.5, 22.5] },
    ])("waits $waits seconds and sends only that piece again", async ({ draw, waits }) => {
      vi.spyOn(Math, "random").mockReturnValue(draw);
      const span = spanMeeting(turnsOf("throttle", 7));

      const clearing = span.clear([TEXT]);
      await vi.advanceTimersByTimeAsync(500);
      expect(span.slots.stats()).toEqual({ inFlight: 0, queued: 0 });
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      await clearing;

      expect(span.waits().slice(0, 7)).toEqual(waits.map((seconds) => seconds * 1_000));
      const sent = span.splitModel.calls.map((call) => call.join());
      expect(sent).toHaveLength(PLANNED + 7);
      expect(new Set(sent).size).toBe(PLANNED);
      expect(sent.filter((piece) => piece === sent[1])).toHaveLength(8);
      expect(span.presidioCalls()).toEqual([]);
      expect(span.priced.map((fact) => fact.characters)).toEqual([9_000]);
      expect(span.usage.map((line) => [line.outcome, line.retried])).toEqual([["ok", true]]);
      expect(span.pressure).toEqual([...Array<string>(7).fill("retry"), "retry_succeeded"]);
    });
  });

  describe("when the throttles open the split breaker and then stop", () => {
    /** @scenario "A throttled piece waits for room and uses up none of its tries" */
    it("is answered by the model after the cool-downs", async () => {
      const span = spanMeeting(turnsOf("throttle", 11));

      const clearing = span.clear([TEXT]);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS - 1);
      await clearing;

      expect(span.splitModel.calls).toHaveLength(PLANNED + 11);
      expect(span.fallbacks).toEqual([]);
      expect(span.priced).toHaveLength(1);
    });
  });

  describe("when the piece also times out or is refused", () => {
    /** @scenario "Only a piece's timeouts and refusals count towards its three tries" */
    it("is answered after two timeouts among five throttles", async () => {
      const span = spanMeeting([
        "throttle",
        "hold",
        "throttle",
        "throttle",
        "hold",
        "throttle",
        "throttle",
      ]);

      const clearing = span.clear([TEXT]);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await clearing;

      expect(span.splitModel.calls).toHaveLength(PLANNED + 7);
      expect(span.fallbacks).toEqual([]);
    });

    /** @scenario "Only a piece's timeouts and refusals count towards its three tries" */
    it.each([
      { turn: "hold", retryOutcome: "timeout" },
      { turn: "fail", retryOutcome: "error" },
    ] as const)(
      "goes to Presidio at its third $turn turn, named by its first failure",
      async ({ turn, retryOutcome }) => {
        const span = spanMeeting(["throttle", turn, "throttle", turn, "throttle", turn]);

        const clearing = span.clear([TEXT]);
        await vi.advanceTimersByTimeAsync(5 * 60_000);

        expect(await clearing).toEqual([PRESIDIO_MASK]);
        expect(span.splitModel.calls).toHaveLength(1 + 6);
        expect(span.usage.map((line) => [line.outcome, line.retryOutcome])).toEqual([
          ["throttled", retryOutcome],
        ]);
      },
    );
  });

  describe("when the model is still full at its 15 minutes", () => {
    /** @scenario "A long batch still throttled at its 15 minutes goes to the fallback as throttled" */
    it("falls back as throttled while the split breaker holds the piece", async () => {
      const span = spanMeeting([], "throttle");

      const clearing = span.clear([TEXT]);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS - 1);
      expect(span.usage).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);

      expect(await clearing).toEqual([PRESIDIO_MASK]);
      expect(span.fallbacks).toEqual(["throttled"]);
      expect(span.usage[0]).toMatchObject({ retried: true, durationMs: 900_000 });
      expect(span.priced).toEqual([]);
    });

    /** @scenario "A long batch still throttled at its 15 minutes goes to the fallback as throttled" */
    it("falls back as throttled while the piece waits with the split breaker closed", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      const { slots, free } = takenSlots();
      const process = setup({ slots, turns: ["throttle"] });
      process.presidio.answerWith(presidioAnswer(1));

      const clearing = process.clear([TEXT]);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS - 500);
      expect(process.splitModel.calls).toEqual([]);
      free();
      await vi.advanceTimersByTimeAsync(500);
      await clearing;

      expect(process.splitModel.calls).toHaveLength(PLANNED);
      expect(process.fallbacks).toEqual(["throttled"]);
    });

    /** @scenario "A long batch still throttled at its 15 minutes goes to the fallback as throttled" */
    it("falls back as throttled while the piece queues for a slot after its wait", async () => {
      const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 });
      const process = setup({ slots, turns: ["throttle"] });
      process.presidio.answerWith(presidioAnswer(1));

      const clearing = process.clear([TEXT]);
      await flush();
      void slots.run({ task: () => new Promise<void>(() => void 0) });
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS - 1);
      expect(slots.stats()).toEqual({ inFlight: 1, queued: 1 });
      expect(process.splitModel.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await clearing;

      expect(process.fallbacks).toEqual(["throttled"]);
    });
  });
});

describe("given split slots shared by long spans", () => {
  /** @scenario "A split span runs up to eight calls at once and waits for a slot again after each one" */
  it("gives a process eight slots, and a span eight calls in flight or waiting", async () => {
    const slots = new ConcurrencyLimiter({
      maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0,
      maxQueued: 100,
    });
    const { clear, splitModel } = setup({ slots, turns: turnsOf({ slowMs: 10_000 }, 40) });

    const firstText = filler(100_000);
    const first = clear([firstText]);
    const second = clear([filler(100_000, 90_000)]);
    await flush();

    // The second span's calls wait for their turn, not in the slots' queue.
    expect(slots.stats()).toEqual({ inFlight: 8, queued: 0 });
    expect(splitModel.inFlight()).toBe(8);
    expect(splitModel.calls.flat().every((piece) => firstText.includes(piece))).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    await Promise.all([first, second]);
    expect(splitModel.maxInFlight()).toBe(8);
  });

  /** @scenario "A split span runs up to eight calls at once and waits for a slot again after each one" */
  it("runs two calls at once on two slots and sends each planned piece exactly once", async () => {
    const text = filler(18_000);
    const { clear, splitModel } = setup({ turns: turnsOf("hold", 8) });
    const clearing = clear([text]);
    await flush();

    while (splitModel.held.length > 0) {
      expect(splitModel.inFlight()).toBeLessThanOrEqual(2);
      splitModel.held.shift()?.release();
      await flush();
    }
    await clearing;

    expect(splitModel.maxInFlight()).toBe(2);
    expect(splitModel.calls).toEqual(
      planSpanCalls([text]).map((call) => call.pieces.map((p) => text.slice(p.start, p.end))),
    );
  });

  /** @scenario "Every organization's split spans take the slots oldest first" */
  it("answers a 9,000-character span after the older 1,000,000-character one", async () => {
    const slots = new ConcurrencyLimiter({ maxConcurrent: 8, maxQueued: 100 });
    const { clear, usage, splitModel } = setup({ slots, turns: turnsOf({ slowMs: 10_000 }, 400) });
    const longText = filler(1_000_000);
    const long = clear([longText]);
    await vi.advanceTimersByTimeAsync(5_000);

    const short = clear([filler(9_000, 2_000_000)]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(usage).toEqual([]);
    expect(splitModel.calls.flat().every((piece) => longText.includes(piece))).toBe(true);

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await Promise.all([long, short]);
    expect(usage.map((line) => [line.characters, line.outcome])).toEqual([
      [1_000_000, "ok"],
      [9_000, "ok"],
    ]);
  });

  /** @scenario "A long batch waits for a split slot and reaches the model" */
  it("waits ten minutes for a slot another span frees and answers from the model", async () => {
    const { slots, free } = takenSlots();
    const { clear, presidioCalls, usage, splitModel, pressure } = setup({ slots });
    const clearing = clear([filler(9_000)]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(splitModel.calls).toHaveLength(0);

    free();
    await flush();
    await clearing;

    expect(presidioCalls()).toHaveLength(0);
    expect(usage.map((line) => line.outcome)).toEqual(["ok"]);
    expect(pressure).toEqual(["slot_wait"]);
    expect(splitModel.maxInFlight()).toBe(1);
  });
});

describe("given a split span that takes nearly all of the slots' next 15 minutes", () => {
  describe("when a long span that cannot finish behind it arrives, and then one that can", () => {
    /** @scenario "A long span that cannot finish behind the spans before it goes to the fallback before any call" */
    it("clears the first by Presidio at once, logged as busy with backlog, and prices only the others", async () => {
      const process = setup({
        slots: new ConcurrencyLimiter({ maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0 }),
        splitTurnOf: (texts) => ({ slowMs: texts.join("").length * 2.5 }),
      });
      // Presidio reads a long text in windows, several to a request: an answer for each.
      for (let batch = 0; batch < 3; batch++) process.presidio.answerWith(presidioAnswer(1_000));
      const tooLate = filler(600_000, 3_000_000);
      const ahead = process.clear([filler(2_000_000)]);
      await flush();

      const late = process.clear([tooLate]);
      const fitting = process.clear([filler(300_000, 4_000_000)]);
      await flush();

      // No time has passed: Presidio answered it while the span before it still runs.
      const [cleared] = await late;
      expect(cleared?.startsWith(PRESIDIO_MASK)).toBe(true);
      expect(process.presidioCalls().length).toBeGreaterThan(0);
      expect(process.fallbacks).toEqual(["busy"]);
      expect(process.fallbackDetails).toEqual(["backlog"]);
      expect(process.usage).toEqual([
        expect.objectContaining({ outcome: "busy", detail: "backlog", characters: 600_000 }),
      ]);
      expect(process.priced).toEqual([]);

      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
      await Promise.all([ahead, fitting]);

      const sentOfLate = process.splitModel.calls.flat().filter((piece) => tooLate.includes(piece));
      expect(sentOfLate).toEqual([]);
      expect(process.usage.slice(1).map((line) => line.outcome)).toEqual(["ok", "ok"]);
      expect(process.priced.map((fact) => fact.characters)).toEqual([2_000_000, 300_000]);
    });
  });
});

describe("given a split span that reaches its 15 minutes", () => {
  /** @scenario "A long batch that gets no split slot within 15 minutes goes to the fallback as busy" */
  it("falls back as busy, calling nothing, when no slot was freed", async () => {
    const { slots } = takenSlots();
    const { clear, presidio, usage, splitModel } = setup({ slots });
    presidio.answerWith(presidioAnswer(1));
    const clearing = clear([filler(9_000)]);

    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS - 1);
    expect(usage).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(await clearing).toEqual([PRESIDIO_MASK]);
    expect(usage.map((line) => line.outcome)).toEqual(["busy"]);
    expect(splitModel.calls).toHaveLength(0);
    expect(slots.stats()).toEqual({ inFlight: 2, queued: 0 });
  });

  /** @scenario "A split span gets 15 minutes for its waits and calls, then goes to the fallback" */
  it("aborts the calls in flight and falls back as timeout", async () => {
    // 64 calls of 30 s on two slots need 16 minutes.
    const { clear, presidio, usage, splitModel } = setup({
      turns: turnsOf({ slowMs: 30_000 }, 100),
    });
    presidio.answerWith(presidioAnswer(1));
    const clearing = clear([filler(240_000)]);

    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS - 1);
    expect(splitModel.inFlight()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);

    expect(await clearing).toEqual([PRESIDIO_MASK]);
    expect(splitModel.inFlight()).toBe(0);
    expect(usage.map((line) => line.outcome)).toEqual(["timeout"]);
  });
});

describe("given the split breaker", () => {
  /** Opens it: three spans' first calls throttled, eight in a row. */
  const openBreaker = async (process: ReturnType<typeof setup>) => {
    const spans = [0, 1, 2].map((n) => process.clear([filler(9_000, n * 50_000)]));
    await vi.advanceTimersByTimeAsync(0);
    expect(process.splitModel.calls).toHaveLength(8);
    return spans;
  };
  const throttling = () =>
    setup({
      slots: new ConcurrencyLimiter({ maxConcurrent: 8, maxQueued: 100 }),
      turns: turnsOf("throttle", 8),
    });

  /** @scenario "A split call's timeout or throttle never stops short batches reaching the model" */
  it("keeps short batches on the model while it is open", async () => {
    const process = throttling();
    const spans = await openBreaker(process);

    await process.clear([filler(2_000)]);

    expect(process.single.calls).toHaveLength(1);
    expect(process.fallbacks).toEqual([]);
    await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.split.coolDownMs);
    await Promise.all(spans);
  });

  /** @scenario "A long batch that meets an open split breaker waits for the next probe" */
  it("holds a long batch back without a slot, then sends one probe and the rest once it answers", async () => {
    const slots = new ConcurrencyLimiter({ maxConcurrent: 8, maxQueued: 100 });
    const process = setup({ slots, turns: [...turnsOf("throttle", 8), "hold"] });
    const spans = await openBreaker(process);
    await vi.advanceTimersByTimeAsync(30_000);
    const met = process.clear([filler(9_000, 200_000)]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(process.splitModel.calls).toHaveLength(8);
    expect(slots.stats()).toEqual({ inFlight: 0, queued: 0 });

    await vi.advanceTimersByTimeAsync(1);
    expect(process.splitModel.calls).toHaveLength(9);
    process.splitModel.held[0]?.release();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([...spans, met]);

    expect(process.presidioCalls()).toHaveLength(0);
    expect(process.usage.map((line) => line.outcome)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  /** @scenario "A long batch that meets an open split breaker waits for the next probe" */
  it("falls back as breaker_open when the breaker still holds the span at its deadline", async () => {
    const process = setup({
      slots: new ConcurrencyLimiter({ maxConcurrent: 8, maxQueued: 100 }),
      turns: turnsOf("throttle", 200),
    });
    for (let batch = 0; batch < 40; batch++) process.presidio.answerWith(presidioAnswer(1));
    // Enough spans that a fresh one takes each probe, so the last one only ever waits.
    const spans = Array.from({ length: 20 }, (_, n) => process.clear([filler(9_000, n * 50_000)]));
    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

    expect(await Promise.all(spans)).toEqual(spans.map(() => [PRESIDIO_MASK]));
    expect(process.fallbacks).toContain("breaker_open");
    const coolDowns = PII_REDACTION_MODEL_SPAN_DEADLINE_MS / MODEL_CALL_RULES.split.coolDownMs;
    expect(process.splitModel.calls.length).toBeLessThanOrEqual(8 + coolDowns);
  });
});

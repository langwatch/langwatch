/**
 * @vitest-environment node
 * Long spans arriving together on one process. A simulation: the real services under a fake clock,
 * over a fake model at 2.5 ms a character that throttles and stalls now and then. It measures our
 * scheduling, never the real Lambda. Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import { PRESIDIO_MASK, presidioAnswer, setup } from "./pii-redaction-model.split-setup.fixture.ts";
import { type FakeTurn, filler } from "./pii-redaction-split.fixture.ts";

const MS_PER_CHARACTER = 2.5;
const THROTTLED_SHARE = 0.02;
/** Calls the model never answers, so each is cut at 50 s and keeps its slot for 60 s. */
const STALLED_SHARE = 0.005;

/** The same numbers on every run: a multiplicative generator over a fixed seed. */
function seededRandom(): () => number {
  let state = 20_261_207;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** One process with its eight slots over a model that behaves as the shares above say. */
function processUnderLoad() {
  const random = seededRandom();
  const answerTime = (texts: readonly string[]): FakeTurn => ({
    slowMs: texts.reduce((total, text) => total + text.length, 0) * MS_PER_CHARACTER,
  });
  return setup({
    slots: new ConcurrencyLimiter({
      maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0,
      maxQueued: 10_000,
    }),
    splitTurnOf: (texts) => {
      const draw = random();
      if (draw < THROTTLED_SHARE) return "throttle";
      return draw < THROTTLED_SHARE + STALLED_SHARE ? "hold" : answerTime(texts);
    },
    singleTurnOf: answerTime,
  });
}

/** `length` characters no other span of the test shares, so no text is answered from a held one. */
const distinct = (length: number, span: number) => filler(length, (span + 1) * 1_000_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockImplementation(seededRandom());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Real time for an hour of simulated traffic, on a busy machine. */
const SIMULATED_HOUR_TIMEOUT_MS = 60_000;

describe("given long spans of 10,000 to 1,000,000 characters and a stream of short batches", () => {
  describe("when 31 long spans of 2,200,000 characters in all arrive together", () => {
    /** @scenario "Long spans of mixed sizes arriving together are all answered by the model" */
    it(
      "answers every one within the deadline, none by Presidio, the small ones first",
      async () => {
        const process = processUnderLoad();
        const sizes = [
          1_000_000,
          300_000,
          ...Array<number>(2).fill(150_000),
          ...Array<number>(3).fill(80_000),
          ...Array<number>(4).fill(40_000),
          ...Array<number>(20).fill(10_000),
        ];
        const total = sizes.reduce((sum, size) => sum + size, 0);
        const started = Date.now();
        const answeredAfterMs = new Map<number, number>();
        const long = sizes.map((size, span) =>
          process
            .clear([distinct(size, span)])
            .then(() => answeredAfterMs.set(span, Date.now() - started)),
        );
        const short: Promise<unknown>[] = [];
        while (answeredAfterMs.size < sizes.length) {
          short.push(process.clear([distinct(2_000, 100 + short.length)]));
          await vi.advanceTimersByTimeAsync(5_000);
          if (Date.now() - started > 2 * PII_REDACTION_MODEL_SPAN_DEADLINE_MS) break;
        }
        await vi.advanceTimersByTimeAsync(5_000);
        await Promise.all([...long, ...short]);

        expect(process.fallbacks).toEqual([]);
        expect(process.presidioCalls()).toHaveLength(0);
        expect(process.usage.every((line) => line.outcome === "ok")).toBe(true);
        expect(process.pressure).toContain("retry");
        const lastMs = Math.max(...answeredAfterMs.values());
        expect(lastMs).toBeLessThan(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
        // Eight slots at 400 characters a second are 3,200; overlaps, retries and the tail take
        // some.
        const perSecond = total / (lastMs / 1_000);
        expect(perSecond).toBeGreaterThan(2_500);
        expect(perSecond).toBeLessThan(3_200);
        const smallMs = sizes.flatMap((size, span) =>
          size === 10_000 ? [answeredAfterMs.get(span) ?? Infinity] : [],
        );
        expect(Math.max(...smallMs)).toBeLessThan(lastMs / 2);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });

  /** Spans of mixed sizes at `perSecond` characters for an hour, then time for the last to end. */
  const hourAt = async (perSecond: number) => {
    const process = processUnderLoad();
    for (let batch = 0; batch < 2_000; batch++) process.presidio.answerWith(presidioAnswer(1));
    const sizes = [10_000, 60_000, 20_000, 200_000, 10_000, 100_000];
    const spans: Promise<(string | null)[]>[] = [];
    for (let elapsedMs = 0; elapsedMs < 60 * 60_000;) {
      const size = sizes[spans.length % sizes.length] ?? 0;
      spans.push(process.clear([distinct(size, spans.length)]));
      const untilNextMs = Math.round((size / perSecond) * 1_000);
      await vi.advanceTimersByTimeAsync(untilNextMs);
      elapsedMs += untilNextMs;
    }
    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
    const cleared = await Promise.all(spans);
    return { process, onPresidio: cleared.filter(([text]) => text === PRESIDIO_MASK).length };
  };

  describe("when they arrive for an hour at 2,700 characters a second", () => {
    /** @scenario "Long spans of mixed sizes arriving together are all answered by the model" */
    it(
      "keeps up, with no span on Presidio",
      async () => {
        const { process, onPresidio } = await hourAt(2_700);

        expect(process.fallbacks).toEqual([]);
        expect(onPresidio).toBe(0);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });

  describe("when they arrive for an hour at 5,000 characters a second", () => {
    /** @scenario "A process given more long text than it can clear sends the rest to Presidio at the deadline" */
    it(
      "falls behind and answers the spans past their deadline from Presidio",
      async () => {
        const { process, onPresidio } = await hourAt(5_000);

        expect(onPresidio).toBeGreaterThan(0);
        expect(process.fallbacks).toHaveLength(onPresidio);
        expect(new Set(process.fallbacks)).toEqual(new Set(["timeout"]));
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });
});

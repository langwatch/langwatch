/**
 * @vitest-environment node
 * Long spans and short batches arriving together. A simulation: the real services under a fake
 * clock, over a fake model at 2.5 ms a character that throttles and stalls. It measures our
 * scheduling, never the real Lambda. Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  batchCharactersOf,
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
  PII_REDACTION_MODEL_TIMEOUT_MS,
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
      "answers every one within the deadline, none by Presidio, the oldest first",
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
        // One organization's spans take the slots oldest first: the first to arrive ends first.
        const order = [...answeredAfterMs.entries()].toSorted(([, a], [, b]) => a - b);
        expect(order[0]?.[0]).toBe(0);
        const smallMs = sizes.flatMap((size, span) =>
          size === 10_000 ? [answeredAfterMs.get(span) ?? Infinity] : [],
        );
        expect(Math.min(...smallMs)).toBeGreaterThan(answeredAfterMs.get(0) ?? Infinity);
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
    /** @scenario "A process given more long text than it can clear sends the rest to the fallback early" */
    it(
      "falls behind and sends the spans it cannot clear to Presidio, most before any call",
      async () => {
        const { process, onPresidio } = await hourAt(5_000);

        expect(onPresidio).toBeGreaterThan(0);
        expect(process.fallbacks).toHaveLength(onPresidio);
        expect(["busy", "timeout", "throttled"]).toEqual(expect.arrayContaining(process.fallbacks));
        const shed = process.fallbackDetails.filter((detail) => detail === "backlog");
        expect(shed.length).toBe(process.fallbacks.filter((reason) => reason === "busy").length);
        expect(shed.length).toBeGreaterThan(onPresidio * 0.8);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });
});

describe("given a model that answers no split call for ten minutes", () => {
  const OUTAGE_MS = 10 * 60_000;

  describe("when three long spans arrive as the outage starts and one after it", () => {
    /** @scenario "The split breaker tries a model that is down at most once a minute" */
    it("tries the model at most once a minute, then answers the spans still waiting", async () => {
      const started = Date.now();
      const sentAt: number[] = [];
      const process = setup({
        slots: new ConcurrencyLimiter({
          maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0,
          maxQueued: 10_000,
        }),
        splitTurnOf: (texts) => {
          sentAt.push(Date.now() - started);
          if (Date.now() - started < OUTAGE_MS) return "hold";
          return { slowMs: batchCharactersOf(texts) * MS_PER_CHARACTER };
        },
      });

      process.presidio.answerWith(presidioAnswer(1));

      const spans = [0, 1, 2].map((span) => process.clear([distinct(80_000, span)]));
      await vi.advanceTimersByTimeAsync(OUTAGE_MS + 1_000);
      spans.push(process.clear([distinct(80_000, 3)]));
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
      await Promise.all(spans);

      const [first, ...tries] = sentAt.filter((at) => at > 0 && at < OUTAGE_MS);
      expect(sentAt.filter((at) => at === 0)).toHaveLength(8);
      expect(first).toBe(PII_REDACTION_MODEL_TIMEOUT_MS + MODEL_CALL_RULES.split.coolDownMs);
      expect(tries.length).toBeGreaterThan(2);
      const gaps = tries.map((at, index) => at - ([first, ...tries][index] ?? 0));
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(60_000);
      // One piece takes each try until its three are used up, which costs its span.
      expect(process.usage.map((line) => line.outcome)).toEqual(["timeout", "ok", "ok", "ok"]);
      expect(process.priced).toHaveLength(3);
    });
  });
});

describe("given four processes over one model that runs 16 calls at once", () => {
  /** Split calls alone may ask for 32 at once, so the model is full while long spans run. */
  const CONCURRENCY = 16;
  const PROCESSES = 4;

  /** The processes, each with its own slots and breakers, and the calls the model refused. */
  const sharedModel = () => {
    const throttles = { short: 0, long: 0 };
    const running = () =>
      processes.reduce((sum, one) => sum + one.single.inFlight() + one.splitModel.inFlight(), 0);
    const turnOf = (size: "short" | "long") => (texts: readonly string[]) => {
      if (running() < CONCURRENCY) {
        const characters = texts.reduce((total, text) => total + text.length, 0);
        return { slowMs: characters * MS_PER_CHARACTER };
      }
      throttles[size]++;
      return "throttle" as const;
    };
    const processes = Array.from({ length: PROCESSES }, () =>
      setup({
        slots: new ConcurrencyLimiter({
          maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0,
          maxQueued: 10_000,
        }),
        singleTurnOf: turnOf("short"),
        splitTurnOf: turnOf("long"),
      }),
    );
    for (const one of processes) {
      for (let batch = 0; batch < 500; batch++) one.presidio.answerWith(presidioAnswer(1));
    }
    const processOf = (turn: number) => {
      const one = processes[turn % PROCESSES];
      if (!one) throw new Error("expected a process");
      return one;
    };
    return { processes, processOf, throttles };
  };

  describe("when long spans and short batches ask for more calls than that for ten minutes", () => {
    /** @scenario "Long and short batches that need more calls than the model runs at once" */
    it(
      "answers every short batch, none by Presidio, each priced once",
      async () => {
        const { processes, processOf, throttles } = sharedModel();
        const long: Promise<unknown>[] = [];
        const short: Promise<(string | null)[]>[] = [];
        for (let second = 0; second < 600; second++) {
          // 60,000 characters every five seconds is 12,000 a second; the model clears 6,400.
          if (second % 5 === 0) {
            long.push(processOf(long.length).clear([distinct(60_000, second)]));
          }
          short.push(processOf(second).clear([distinct(1_000, 1_000 + second)]));
          await vi.advanceTimersByTimeAsync(1_000);
        }
        await vi.advanceTimersByTimeAsync(2 * PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
        const cleared = await Promise.all(short);
        await Promise.all(long);

        const shortLines = processes
          .flatMap((one) => one.usage)
          .filter((line) => line.characters === 1_000);
        const outcomes = shortLines.map((line) => line.outcome);
        expect(outcomes.filter((outcome) => outcome !== "ok")).toEqual([]);
        expect(cleared.filter(([text]) => text === PRESIDIO_MASK)).toEqual([]);
        expect(shortLines).toHaveLength(600);
        expect(throttles.short).toBeGreaterThan(50);
        expect(
          processes.flatMap((one) => one.priced).filter((fact) => fact.characters === 1_000),
        ).toHaveLength(600);
        // It is asked for twice what it clears, so some long spans run out of time or are shed
        // before any call, none for its tries or throttles sooner.
        const longFallbacks = processes
          .flatMap((one) => one.usage)
          .filter((line) => line.characters === 60_000 && line.outcome !== "ok");
        expect(
          longFallbacks.filter(
            (line) =>
              line.durationMs < PII_REDACTION_MODEL_SPAN_DEADLINE_MS &&
              !(line.outcome === "busy" && line.detail === "backlog"),
          ),
        ).toEqual([]);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });

  describe("when a burst of long spans arrives beside short batches for five minutes", () => {
    /** @scenario "A burst of long spans beside short batches is answered by a full model" */
    it(
      "answers every long span and every short batch, none by Presidio, each priced once",
      async () => {
        const { processes, processOf, throttles } = sharedModel();
        const sizes = [80_000, 40_000, 40_000, 20_000, 10_000, 10_000];
        const batches: Promise<unknown>[] = [];
        for (let second = 0; second < 300; second++) {
          const size = sizes[second % sizes.length] ?? 0;
          if (second < PROCESSES * sizes.length) {
            batches.push(processOf(second >> 1).clear([distinct(size, second)]));
          }
          batches.push(processOf(second).clear([distinct(4_000, 1_000 + second)]));
          await vi.advanceTimersByTimeAsync(1_000);
        }
        await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
        await Promise.all(batches);

        const lines = processes.flatMap((one) => one.usage);
        expect(lines.filter((line) => line.outcome !== "ok")).toEqual([]);
        expect(processes.flatMap((one) => one.presidioCalls())).toEqual([]);
        expect(processes.flatMap((one) => one.priced)).toHaveLength(batches.length);
        expect(throttles.long).toBeGreaterThan(50);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });
});

describe("given one process and a burst of more long text than it clears in 15 minutes", () => {
  /** Spans of `sizes` arriving at `arrivalsMs` (0 when absent); each one's end and outcome. */
  const burst = async ({ sizes, arrivalsMs = [] }: { sizes: number[]; arrivalsMs?: number[] }) => {
    const process = processUnderLoad();
    // Presidio reads a long text in windows, several to a request: an answer for each.
    for (let batch = 0; batch < 3 * sizes.length; batch++) {
      process.presidio.answerWith(presidioAnswer(1_000));
    }
    const texts = sizes.map((size, span) => distinct(size, span));
    const started = Date.now();
    const ends = texts.map(async (text, span) => {
      const atMs = arrivalsMs[span] ?? 0;
      if (atMs > 0) await new Promise((wake) => setTimeout(wake, atMs));
      const [cleared] = await process.clear([text]);
      const onModel = !cleared?.startsWith(PRESIDIO_MASK);
      return { span, onModel, doneMs: Date.now() - started - atMs };
    });
    await vi.advanceTimersByTimeAsync(
      Math.max(0, ...arrivalsMs) + 2 * PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
    );
    const spans = await Promise.all(ends);
    const answered = new Set(texts.filter((_, span) => spans[span]?.onModel));
    // What the model ran for spans that still went to Presidio: wasted calls.
    const sent = process.splitModel.calls.flat();
    const wasted = sent.filter((piece) => ![...answered].some((text) => text.includes(piece)));
    const characters = (pieces: string[]) => pieces.reduce((sum, piece) => sum + piece.length, 0);
    return {
      process,
      spans,
      onModel: spans.filter((span) => span.onModel),
      wastedShare: characters(wasted) / Math.max(1, characters(sent)),
    };
  };

  describe("when 20 spans of 300,000 characters and one of 1,000,000 arrive together", () => {
    /** @scenario "A burst of long spans finishes oldest first, and only the tail goes to the fallback" */
    it(
      "answers the oldest within their deadline and sheds the rest before any call",
      async () => {
        const sizes = [1_000_000, ...Array<number>(20).fill(300_000)];
        const { process, spans, onModel, wastedShare } = await burst({ sizes });

        // 7,000,000 characters at about 3,000 a second need 40 minutes: about a third fits.
        expect(onModel.length).toBeGreaterThanOrEqual(5);
        expect(onModel.map((span) => span.span)).toEqual(
          spans.slice(0, onModel.length).map((span) => span.span),
        );
        expect(Math.max(...onModel.map((span) => span.doneMs))).toBeLessThan(
          PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
        );
        const fallbacks = process.fallbacks.map((reason, at) => [
          reason,
          process.fallbackDetails[at],
        ]);
        expect(fallbacks).toEqual(Array(sizes.length - onModel.length).fill(["busy", "backlog"]));
        expect(wastedShare).toBeLessThan(0.05);
        expect(process.priced).toHaveLength(onModel.length);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });

  describe("when 29 spans of 100,000 characters arrive together and one more ten minutes later", () => {
    /** @scenario "A burst of long spans finishes oldest first, and only the tail goes to the fallback" */
    it(
      "answers most of them within their deadline and sheds the rest before any call",
      async () => {
        const sizes = Array<number>(30).fill(100_000);
        const arrivalsMs = sizes.map((_, span) => (span === 29 ? 10 * 60_000 : 0));
        const { process, spans, onModel, wastedShare } = await burst({ sizes, arrivalsMs });

        expect(onModel.length).toBeGreaterThan(sizes.length / 2);
        expect(spans[29]?.onModel).toBe(true);
        expect(Math.max(...onModel.map((span) => span.doneMs))).toBeLessThan(
          PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
        );
        expect(process.fallbackDetails.every((detail) => detail === "backlog")).toBe(true);
        expect(wastedShare).toBeLessThan(0.05);
        expect(process.priced).toHaveLength(onModel.length);
      },
      SIMULATED_HOUR_TIMEOUT_MS,
    );
  });
});

/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as metricsModule from "../../../metrics.ts";
import { DatabasePressureGate, type DatabasePressureGateOptions } from "../databasePressureGate.ts";

const { held, pausedSeconds, limitGauge } = vi.hoisted(() => ({
  held: vi.fn(),
  pausedSeconds: vi.fn<(sample: { mode: string; seconds: number }) => void>(),
  limitGauge: vi.fn(),
}));
vi.mock("../../../metrics.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof metricsModule>()),
  incrementEsProcessOutboxPressureHeld: held,
  addEsProcessOutboxPressurePausedSeconds: pausedSeconds,
  setEsProcessOutboxPressureLimit: limitGauge,
}));

const INFO = 30;
const BATCH = 100;

/** A gate over a clock the test owns: each probe takes `probeMs` of it, each reading a second. */
function gateOver(options: Partial<DatabasePressureGateOptions> = {}) {
  const { logger, lines } = createTestLogger();
  const database = { clock: 0, probeMs: 1, failing: false, probes: 0, coldMs: 0 };
  const gate = new DatabasePressureGate({
    probe: async () => {
      database.probes += 1;
      database.clock += database.probeMs + database.coldMs;
      database.coldMs = 0;
      if (database.failing) throw new Error("database unavailable");
    },
    mode: "enforce",
    logger,
    now: () => database.clock,
    random: () => 0.5,
    ...options,
  });
  /** One drain that leases nothing: a second of clock, then what the gate has room for. */
  const budget = async (): Promise<number> => {
    database.clock += 1_000;
    const granted = await gate.leaseBudget({ batchSize: BATCH });
    // Observing does not wait for its reading: let it land before the next step.
    await new Promise((resolve) => setImmediate(resolve));
    return granted;
  };
  const read = async (times: number): Promise<number[]> => {
    const budgets: number[] = [];
    for (let index = 0; index < times; index += 1) budgets.push(await budget());
    return budgets;
  };
  /** The warm-up probe, which is no reading, then calm ones until the bound is `limit`. */
  const growTo = (limit: number): Promise<number[]> => read(limit);
  const messages = () => lines.filter((line) => line.level === INFO).map((line) => line.msg);
  return { gate, database, budget, read, growTo, messages };
}

/** The warm-up and a calm reading, so the gate knows a quiet probe, then slow ones to a pause. */
async function pause(harness: ReturnType<typeof gateOver>): Promise<void> {
  await harness.read(2);
  harness.database.probeMs = 200;
  for (let reading = 0; reading < 10 && !harness.gate.snapshot().paused; reading += 1) {
    await harness.budget();
  }
  expect(harness.gate.snapshot().paused).toBe(true);
}

beforeEach(() => {
  held.mockClear();
  pausedSeconds.mockClear();
  limitGauge.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("DatabasePressureGate", () => {
  describe("given a gate that has taken no reading", () => {
    /** @scenario "A new gate starts by admitting one intent at a time" */
    it("admits one intent and refuses a second while the first runs", () => {
      const { gate } = gateOver();

      expect(gate.tryAcquire()).toBe(true);
      expect(gate.tryAcquire()).toBe(false);
      gate.release();
      expect(gate.tryAcquire()).toBe(true);
    });
  });

  describe("given a probe that answers quickly", () => {
    /** @scenario "A calm probe grows the bound by one" */
    it("admits four at once after three readings", async () => {
      const { budget, read } = gateOver();
      await budget();

      expect(await read(3)).toEqual([2, 3, 4]);
    });

    it("never grows past its ceiling", async () => {
      const { read } = gateOver({ maxLimit: 3 });

      expect(await read(6)).toEqual([1, 2, 3, 3, 3, 3]);
    });
  });

  describe("given a first probe that is slow because its connection is cold", () => {
    /** @scenario "A cold first probe is not a reading" */
    it("leaves the bound at one, and does not become the quietest probe either", async () => {
      const harness = gateOver();
      harness.database.probeMs = 400;

      expect(await harness.budget()).toBe(1);
      expect(harness.gate.snapshot().smoothedProbeMs).toBeNull();

      harness.database.probeMs = 1;
      expect(await harness.read(2)).toEqual([2, 3]);
    });
  });

  describe("given two outboxes sharing a gate that admits four", () => {
    /** @scenario "Outboxes sharing the gate run no more than its bound between them" */
    it("offers each the room there is, and starts only four intents between them", async () => {
      const { gate, growTo } = gateOver();
      await growTo(4);

      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(3);
      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(3);
      const started = Array.from({ length: 6 }, () => gate.tryAcquire());

      expect(started).toEqual([true, true, true, true, false, false]);
      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(0);
    });

    /** @scenario "A drain that never settles holds nothing back from the other outboxes" */
    it("keeps its room on offer whatever a drain that leased never does", async () => {
      const { gate, growTo } = gateOver();
      await growTo(4);

      for (let drain = 0; drain < 50; drain += 1) await gate.leaseBudget({ batchSize: 10 });

      expect(await gate.leaseBudget({ batchSize: 10 })).toBe(4);
      expect(gate.tryAcquire()).toBe(true);
    });
  });

  describe("given a bound that fell after a drain leased", () => {
    /** @scenario "A message leased before the bound fell is handed back" */
    it("refuses the intents past the new bound", async () => {
      const harness = gateOver();
      await harness.growTo(4);
      expect(await harness.gate.leaseBudget({ batchSize: 4 })).toBe(4);
      expect(harness.gate.tryAcquire()).toBe(true);
      expect(harness.gate.tryAcquire()).toBe(true);
      expect(harness.gate.tryAcquire()).toBe(true);

      harness.database.probeMs = 200;
      await harness.budget();

      expect(harness.gate.snapshot().limit).toBe(2);
      expect(harness.gate.tryAcquire()).toBe(false);
    });
  });

  describe("given a gate admitting eight and one slow probe among calm ones", () => {
    /** @scenario "One slow probe tightens the bound until the average falls back" */
    it("halves on each reading the average stays over the threshold, then grows again", async () => {
      const harness = gateOver();
      await harness.growTo(8);

      harness.database.probeMs = 20;
      expect(await harness.budget()).toBe(4);
      harness.database.probeMs = 1;

      // The average goes 6.7, 5.0, 3.8 and then 2.9, against a threshold of three.
      expect(await harness.read(4)).toEqual([2, 1, 2, 3]);
      expect(harness.gate.snapshot().paused).toBe(false);
    });

    /** @scenario "One very slow probe can pause background work by itself" */
    it("pauses after one very slow probe, and resumes once the average has worn off", async () => {
      const harness = gateOver();
      await harness.growTo(8);

      harness.database.probeMs = 500;
      expect(await harness.budget()).toBe(4);
      harness.database.probeMs = 1;

      expect(await harness.read(3)).toEqual([2, 1, 0]);
      expect(harness.gate.snapshot().paused).toBe(true);
      expect(await harness.read(11)).toEqual([...Array<number>(9).fill(0), 1, 2]);
    });
  });

  describe("given a gate admitting eight and a probe that turns slow", () => {
    /** @scenario "A slow probe halves the bound and then pauses background work" */
    it("goes to four, two and one from the first slow probe, then pauses and says so once", async () => {
      const harness = gateOver();
      await harness.growTo(8);
      harness.database.probeMs = 200;

      expect(await harness.read(6)).toEqual([4, 2, 1, 0, 0, 0]);
      expect(harness.gate.snapshot().paused).toBe(true);
      expect(harness.messages()).toEqual(["Outbox work paused: the database probe reads as busy"]);
    });
  });

  describe("given paused background work", () => {
    /** @scenario "Work resumes one intent at a time when the probe calms" */
    it("admits one at once when the probe answers quickly again, then two", async () => {
      const harness = gateOver();
      await pause(harness);
      harness.database.probeMs = 1;

      let resumedWith = 0;
      for (let reading = 0; reading < 12 && resumedWith === 0; reading += 1) {
        resumedWith = await harness.budget();
      }

      expect(resumedWith).toBe(1);
      expect(await harness.budget()).toBe(2);
      expect(harness.messages().at(-1)).toBe("Outbox work resumed: the database probe calmed");
    });

    it("keeps the one on offer when the drain it went to found nothing to run", async () => {
      const harness = gateOver();
      await pause(harness);
      harness.database.clock += 30_000;

      expect(await harness.budget()).toBe(1);
      expect(await harness.budget()).toBe(1);
    });

    /** @scenario "Paused work restarts after the maximum pause" */
    it("admits one intent each maximum pause while the probe stays slow", async () => {
      const harness = gateOver();
      await pause(harness);

      harness.database.clock += 30_000;
      expect(await harness.gate.leaseBudget({ batchSize: BATCH })).toBe(1);
      expect(harness.gate.tryAcquire()).toBe(true);
      expect(harness.gate.tryAcquire()).toBe(false);
      harness.gate.release();
      expect(await harness.budget()).toBe(0);
      expect(harness.gate.tryAcquire()).toBe(false);

      harness.database.clock += 30_000;
      expect(await harness.budget()).toBe(1);
    });

    /** @scenario "The maximum pause lets one intent start beside a long-running one" */
    it("starts one each maximum pause while an earlier intent is still running", async () => {
      const harness = gateOver();
      await harness.growTo(4);
      expect(harness.gate.tryAcquire()).toBe(true);
      await pause(harness);
      expect(harness.gate.snapshot().inFlight).toBe(1);
      const started: boolean[] = [];

      for (let pauses = 0; pauses < 3; pauses += 1) {
        harness.database.clock += 30_000;
        expect(await harness.gate.leaseBudget({ batchSize: BATCH })).toBe(1);
        started.push(harness.gate.tryAcquire(), harness.gate.tryAcquire());
      }

      expect(started).toEqual([true, false, true, false, true, false]);
    });
  });

  describe("given a gate admitting two and a probe query that fails", () => {
    /** @scenario "A probe that fails reads as busy" */
    it("admits one at once", async () => {
      const harness = gateOver();
      await harness.growTo(2);
      harness.database.failing = true;

      expect(await harness.budget()).toBe(1);
    });
  });

  describe("given a probe that has not answered by its deadline", () => {
    let gate: DatabasePressureGate;
    let clock: number;
    let probes: number;
    let atDeadline: number;
    let settle: { answer: () => void; fail: (error: Error) => void };

    beforeEach(async () => {
      vi.useFakeTimers();
      clock = 0;
      probes = 0;
      let hung = false;
      gate = new DatabasePressureGate({
        probe: () => {
          probes += 1;
          if (!hung) return Promise.resolve();
          hung = false;
          return new Promise<void>((answer, fail) => (settle = { answer, fail }));
        },
        mode: "enforce",
        logger: createTestLogger().logger,
        now: () => clock,
        random: () => 0.5,
      });
      for (let reading = 0; reading < 4; reading += 1) await nextBudget();
      hung = true;

      const held = nextBudget();
      await vi.advanceTimersByTimeAsync(2_000);
      atDeadline = await held;
    });

    /** A second of clock, then a reading; no timer runs, so it cannot wait out a deadline. */
    function nextBudget(): Promise<number> {
      clock += 1_000;
      return gate.leaseBudget({ batchSize: BATCH });
    }

    /** @scenario "A probe that never answers reads as busy" */
    it("reads as busy at its deadline, and the next reading does not wait for it", async () => {
      expect(atDeadline).toBe(2);
      expect(await nextBudget()).toBe(1);
    });

    /** @scenario "No second probe starts while one is unanswered" */
    it("starts no other probe until it answers", async () => {
      const started = probes;

      expect([await nextBudget(), await nextBudget()]).toEqual([1, 0]);
      expect(probes).toBe(started);

      settle.answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(await nextBudget()).toBe(1);
      expect(probes).toBe(started + 1);
    });

    /** @scenario "No second probe starts while one is unanswered" */
    it("probes again after it fails late", async () => {
      const started = probes;

      settle.fail(new Error("pool timeout"));
      await vi.advanceTimersByTimeAsync(0);

      expect(await nextBudget()).toBe(3);
      expect(probes).toBe(started + 1);
    });
  });

  describe("given an overload that lasts twenty minutes", () => {
    /** @scenario "An overload longer than a few minutes still reads as busy" */
    it("stays paused through all of it", async () => {
      const harness = gateOver();
      await pause(harness);
      const budgets = new Set<number>();

      for (let second = 0; second < 20 * 60; second += 1) {
        harness.database.clock += 1_000;
        await harness.gate.leaseBudget({ batchSize: BATCH });
        budgets.add(harness.gate.snapshot().limit);
        if (!harness.gate.snapshot().paused) break;
      }

      expect(harness.gate.snapshot().paused).toBe(true);
      expect([...budgets]).toEqual([1]);
    });
  });

  describe("given every probe takes the same time, above the floor", () => {
    /** @scenario "A slow link is not mistaken for a busy database" */
    it("keeps growing the bound", async () => {
      const harness = gateOver();
      harness.database.probeMs = 40;

      expect(await harness.read(5)).toEqual([1, 2, 3, 4, 5]);
    });
  });

  describe("given observe mode and a slow probe", () => {
    /** @scenario "Observe mode admits everything" */
    it("admits every intent and counts each one enforce would have held", async () => {
      const harness = gateOver({ mode: "observe" });
      await pause(harness);

      expect(await harness.read(3)).toEqual([BATCH, BATCH, BATCH]);
      expect(harness.gate.tryAcquire()).toBe(true);
      expect(harness.gate.tryAcquire()).toBe(true);
      expect(held).toHaveBeenCalledWith({ mode: "observe", held: "intent" });
      expect(held).toHaveBeenCalledWith({ mode: "observe", held: "drain" });
    });

    /** @scenario "Observe mode counts a pause as enforce would run it" */
    it("does not count the one intent enforce would start each maximum pause", async () => {
      const harness = gateOver({ mode: "observe" });
      await pause(harness);
      const uncountedAt: number[] = [];

      for (let second = 1; second <= 61; second += 1) {
        harness.database.clock += 1_000;
        held.mockClear();
        expect(harness.gate.tryAcquire()).toBe(true);
        harness.gate.release();
        if (held.mock.calls.length === 0) uncountedAt.push(second);
      }

      expect(uncountedAt).toEqual([30, 60]);
    });
  });

  describe("given observe mode and a calm gate admitting four", () => {
    /** @scenario "Observe mode counts only what enforce would have held" */
    it("counts the two intents past the bound and no drain", async () => {
      const harness = gateOver({ mode: "observe" });
      await harness.growTo(4);
      held.mockClear();

      expect(await harness.gate.leaseBudget({ batchSize: BATCH })).toBe(BATCH);
      for (let intent = 0; intent < 6; intent += 1) expect(harness.gate.tryAcquire()).toBe(true);

      expect(held.mock.calls).toEqual([
        [{ mode: "observe", held: "intent" }],
        [{ mode: "observe", held: "intent" }],
      ]);
    });
  });

  describe("given two gates that draw different jitter", () => {
    /** @scenario "Worker processes do not take their readings in step" */
    it("waits different times before the next reading", async () => {
      const early = gateOver({ random: () => 0 });
      const late = gateOver({ random: () => 0.999 });
      await early.budget();
      await late.budget();

      early.database.clock += 400;
      late.database.clock += 400;
      await early.gate.leaseBudget({ batchSize: BATCH });
      await late.gate.leaseBudget({ batchSize: BATCH });

      expect(early.database.probes).toBe(2);
      expect(late.database.probes).toBe(1);
    });
  });
});

describe("DatabasePressureGate judging what is busy", () => {
  describe("given a quietest probe of 0.2 ms and then probes of 1.5 ms", () => {
    /** @scenario "The floor decides what is busy on a fast database" */
    it.each([
      { floorMs: 2, budgets: [3, 4, 5, 6] },
      { floorMs: 0.5, budgets: [3, 1, 0, 0] },
    ])("offers $budgets with a floor of $floorMs ms", async ({ floorMs, budgets }) => {
      const harness = gateOver({ floorMs });
      harness.database.probeMs = 0.2;
      await harness.growTo(2);

      harness.database.probeMs = 1.5;

      expect(await harness.read(4)).toEqual(budgets);
    });
  });

  describe("given one quiet minute and then probes forty times as slow", () => {
    /** @scenario "The quietest probe counts for an hour" */
    it.each([
      { when: "just inside the hour", minutes: 59, limit: 2 },
      { when: "just past the hour", minutes: 60, limit: 5 },
    ])("moves a bound of four to $limit $when", async ({ minutes, limit }) => {
      const harness = gateOver();
      await harness.growTo(4);
      harness.database.clock = minutes * 60_000;
      harness.database.probeMs = 40;

      await harness.budget();

      expect(harness.gate.snapshot().limit).toBe(limit);
    });
  });
});

describe("DatabasePressureGate metrics", () => {
  let harness: ReturnType<typeof gateOver>;

  beforeEach(() => {
    harness = gateOver();
  });

  /** @scenario "The limit metric follows the bound and is nought while paused" */
  it("sets the gauge after a calm reading, a halving and a pause", async () => {
    await harness.growTo(4);
    expect(limitGauge).toHaveBeenLastCalledWith({ mode: "enforce", limit: 4 });

    harness.database.probeMs = 200;
    await harness.budget();
    expect(limitGauge).toHaveBeenLastCalledWith({ mode: "enforce", limit: 2 });

    await harness.read(2);
    expect(harness.gate.snapshot().paused).toBe(true);
    expect(limitGauge).toHaveBeenLastCalledWith({ mode: "enforce", limit: 0 });
  });

  /** @scenario "Paused time is counted once, in seconds" */
  it("adds up to the length of the pause, and to nothing more once work resumes", async () => {
    const total = () => pausedSeconds.mock.calls.reduce((sum, [{ seconds }]) => sum + seconds, 0);
    await pause(harness);
    expect(total()).toBe(0);
    const pausedAt = harness.database.clock;

    // Five readings, each a second apart and 200 ms long.
    await harness.read(5);
    expect(total()).toBeCloseTo(6);

    harness.database.probeMs = 1;
    while (harness.gate.snapshot().paused) await harness.budget();
    const resumedAt = harness.database.clock;
    await harness.read(3);
    expect(total()).toBeCloseTo((resumedAt - pausedAt) / 1000);
    expect(pausedSeconds).toHaveBeenLastCalledWith({
      mode: "enforce",
      seconds: expect.closeTo(1.001),
    });
  });

  /** @scenario "Enforce mode counts each drain and intent it holds" */
  it("counts one refused intent, then one refused drain", async () => {
    await harness.budget();
    expect(harness.gate.tryAcquire()).toBe(true);
    expect(held).not.toHaveBeenCalled();

    expect(harness.gate.tryAcquire()).toBe(false);
    expect(held.mock.calls).toEqual([[{ mode: "enforce", held: "intent" }]]);

    held.mockClear();
    expect(await harness.gate.leaseBudget({ batchSize: BATCH })).toBe(0);
    expect(held.mock.calls).toEqual([[{ mode: "enforce", held: "drain" }]]);
  });

  /** @scenario "Observe mode logs what would have happened" */
  it("never says in observe mode that work paused or resumed", async () => {
    const observing = gateOver({ mode: "observe" });
    await pause(observing);
    observing.database.probeMs = 1;
    while (observing.gate.snapshot().paused) await observing.budget();

    expect(observing.messages()).toEqual([
      "Outbox work would pause: the database probe reads as busy",
      "Outbox work would resume: the database probe calmed",
    ]);
  });
});

describe("DatabasePressureGate without a free slot", () => {
  describe("given a calm probe and a bound full of intents that never settle", () => {
    /** @scenario "A bound full of hung deliveries still lets one intent start each maximum pause" */
    it("starts one more every thirty seconds, and none in between", async () => {
      const harness = gateOver({ maxLimit: 4 });
      await harness.growTo(4);
      for (let hung = 0; hung < 4; hung += 1) expect(harness.gate.tryAcquire()).toBe(true);
      const started: boolean[] = [];

      for (let waits = 0; waits < 3; waits += 1) {
        harness.database.clock += 28_000;
        expect(await harness.budget()).toBe(0);
        started.push(harness.gate.tryAcquire());
        expect(await harness.budget()).toBe(1);
        started.push(harness.gate.tryAcquire(), harness.gate.tryAcquire());
        harness.gate.release();
      }

      expect(started).toEqual([false, true, false, false, true, false, false, true, false]);
      expect(harness.gate.snapshot()).toMatchObject({ paused: false, limit: 4, inFlight: 4 });
    });

    it("counts the wait from when the room went, not from an older start", async () => {
      const harness = gateOver();
      await harness.growTo(4);
      for (let running = 0; running < 2; running += 1) harness.gate.tryAcquire();
      harness.database.clock += 60_000;
      await harness.budget();
      harness.database.probeMs = 200;

      expect(await harness.budget()).toBe(0);
      expect(harness.gate.tryAcquire()).toBe(false);
    });
  });
});

describe("DatabasePressureGate after an idle spell", () => {
  let harness: ReturnType<typeof gateOver>;
  let before: number;

  beforeEach(async () => {
    harness = gateOver();
    await harness.read(4);
    before = harness.gate.snapshot().limit;
  });

  /** @scenario "A probe after an idle spell is taken again" */
  it("keeps its bound through one slow probe that may have opened a connection", async () => {
    const probes = harness.database.probes;
    harness.database.clock += 60_000;
    harness.database.coldMs = 200;

    await harness.budget();

    expect(harness.database.probes).toBe(probes + 2);
    expect(harness.gate.snapshot()).toMatchObject({ limit: before + 1, paused: false });
  });

  /** @scenario "Drains far apart still read a busy database" */
  it("tightens its bound when every drain comes after an idle spell", async () => {
    harness.database.probeMs = 200;

    harness.database.clock += 60_000;
    await harness.budget();
    harness.database.clock += 60_000;
    await harness.budget();

    expect(harness.gate.snapshot().limit).toBeLessThan(before);
  });

  /** @scenario "A probe that fails while its connection may be opening is not a reading" */
  it("keeps its bound when the first probe after an idle spell fails", async () => {
    harness.database.clock += 60_000;
    harness.database.failing = true;

    await harness.budget();

    expect(harness.gate.snapshot()).toMatchObject({ limit: before, paused: false });
  });

  /** @scenario "A database that never answers reads as busy once the grace is spent" */
  it("tightens its bound at the second failure when drains are over ten seconds apart", async () => {
    harness.database.failing = true;

    harness.database.clock += 10_000;
    await harness.budget();
    expect(harness.gate.snapshot().limit).toBe(before);

    harness.database.clock += 10_000;
    await harness.budget();
    expect(harness.gate.snapshot().limit).toBe(before / 2);
  });
});

describe("DatabasePressureGate when a probe after an idle spell is slow to answer", () => {
  let gate: DatabasePressureGate;
  /** How long the database takes over each probe; null never answers. */
  let answerMs: number | null;
  /** Whether a probe that settles is refused rather than answered. */
  let failing: boolean;
  let before: number;

  beforeEach(async () => {
    vi.useFakeTimers();
    answerMs = 0;
    failing = false;
    gate = new DatabasePressureGate({
      probe: () =>
        new Promise<void>((answer, fail) => {
          const settle = failing ? () => fail(new Error("database unavailable")) : answer;
          if (answerMs !== null) setTimeout(settle, answerMs);
        }),
      mode: "observe",
      logger: createTestLogger().logger,
      now: () => Date.now(),
      random: () => 0.5,
    });
    await limitsOver({ drains: 4 });
    before = gate.snapshot().limit;
    await vi.advanceTimersByTimeAsync(60_000);
  });

  /** The bound at the end of the wait after each drain; observing, no drain waits for a probe. */
  async function limitsOver({ drains, everyMs = 1_000 }: { drains: number; everyMs?: number }) {
    const limits: number[] = [];
    for (let drain = 0; drain < drains; drain += 1) {
      await gate.leaseBudget({ batchSize: BATCH });
      await vi.advanceTimersByTimeAsync(everyMs);
      limits.push(gate.snapshot().limit);
    }
    return limits;
  }

  /** @scenario "A probe that fails while its connection may be opening is not a reading" */
  it("keeps its bound through every reading until the probe answers after five seconds", async () => {
    answerMs = 5_000;

    expect(await limitsOver({ drains: 5 })).toEqual(Array<number>(5).fill(before));

    answerMs = 0;
    expect(await limitsOver({ drains: 1 })).toEqual([before + 1]);
  });

  /** @scenario "A database that never answers reads as busy once the grace is spent" */
  it("keeps its bound for ten seconds without an answer, then tightens it", async () => {
    answerMs = null;

    expect(await limitsOver({ drains: 10 })).toEqual(Array<number>(10).fill(before));
    expect(await limitsOver({ drains: 1 })).toEqual([before / 2]);
  });

  /** @scenario "A slow connection that answers late gives the grace back" */
  it("never tightens when each drain opens a connection that takes 2.5 seconds", async () => {
    answerMs = 2_500;

    const limits = await limitsOver({ drains: 6, everyMs: 30_000 });

    expect(limits).toEqual(Array<number>(6).fill(before));
  });

  /** @scenario "A probe soon after a late answer gets no grace" */
  it("reads the silence after a late answer as busy at its deadline", async () => {
    answerMs = 2_500;
    await limitsOver({ drains: 3 });
    answerMs = null;

    expect(await limitsOver({ drains: 2 })).toEqual([before, before / 2]);
  });

  /** @scenario "A probe soon after a late answer gets no grace" */
  it("reads a failure one second after a late answer as busy", async () => {
    answerMs = 8_000;
    expect(await limitsOver({ drains: 1, everyMs: 9_000 })).toEqual([before]);
    answerMs = 1_500;
    failing = true;

    expect(await limitsOver({ drains: 1, everyMs: 2_000 })).toEqual([before / 2]);
  });

  /** @scenario "Silence after another idle spell gets a fresh grace before it reads as busy" */
  it("forgives the first silent drain thirty seconds on, then tightens at the next", async () => {
    answerMs = 2_500;
    await limitsOver({ drains: 1, everyMs: 30_000 });
    answerMs = null;

    expect(await limitsOver({ drains: 2, everyMs: 30_000 })).toEqual([before, before / 2]);
  });
});

describe("DatabasePressureGate observing a database that does not answer", () => {
  /** @scenario "Observe mode never waits for a reading" */
  it("hands the drain its whole batch before the probe settles", async () => {
    vi.useFakeTimers();
    let answer: () => void = () => undefined;
    let budget: number | undefined;
    const gate = new DatabasePressureGate({
      probe: () => new Promise<void>((resolve) => (answer = resolve)),
      mode: "observe",
      logger: createTestLogger().logger,
    });

    const asked = gate.leaseBudget({ batchSize: BATCH }).then((granted) => (budget = granted));
    // No time passes, so neither the probe nor its two-second deadline can have settled it.
    await vi.advanceTimersByTimeAsync(0);

    expect(budget).toBe(BATCH);
    answer();
    await asked;
  });
});

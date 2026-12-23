/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as metricsModule from "../../../metrics.ts";
import { DatabasePressureGate, type DatabasePressureGateOptions } from "../databasePressureGate.ts";

const { held, pausedSeconds } = vi.hoisted(() => ({ held: vi.fn(), pausedSeconds: vi.fn() }));
vi.mock("../../../metrics.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof metricsModule>()),
  incrementEsProcessOutboxPressureHeld: held,
  addEsProcessOutboxPressurePausedSeconds: pausedSeconds,
}));

const INFO = 30;
const BATCH = 100;

/** A gate over a clock the test owns: each probe takes `probeMs` of it, each reading a second. */
function gateOver(options: Partial<DatabasePressureGateOptions> = {}) {
  const { logger, lines } = createTestLogger();
  const database = { clock: 0, probeMs: 1, failing: false, probes: 0 };
  const gate = new DatabasePressureGate({
    probe: async () => {
      database.probes += 1;
      database.clock += database.probeMs;
      if (database.failing) throw new Error("database unavailable");
    },
    mode: "enforce",
    logger,
    now: () => database.clock,
    random: () => 0.5,
    ...options,
  });
  /** One drain that leases nothing: a second of clock, a grant, and the grant handed back. */
  const budget = async (): Promise<number> => {
    database.clock += 1_000;
    const granted = await gate.leaseBudget({ batchSize: BATCH });
    gate.returnBudget({ granted });
    return granted;
  };
  const read = async (times: number): Promise<number[]> => {
    const budgets: number[] = [];
    for (let index = 0; index < times; index += 1) budgets.push(await budget());
    return budgets;
  };
  const messages = () => lines.filter((line) => line.level === INFO).map((line) => line.msg);
  return { gate, database, budget, read, messages };
}

/** One calm reading, so the gate knows a quiet probe, then slow ones until it pauses. */
async function pause(harness: ReturnType<typeof gateOver>): Promise<void> {
  await harness.budget();
  harness.database.probeMs = 200;
  for (let reading = 0; reading < 10 && !harness.gate.snapshot().paused; reading += 1) {
    await harness.budget();
  }
  expect(harness.gate.snapshot().paused).toBe(true);
}

beforeEach(() => {
  held.mockClear();
  pausedSeconds.mockClear();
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
      const { read } = gateOver();

      expect(await read(3)).toEqual([2, 3, 4]);
    });

    it("never grows past its ceiling", async () => {
      const { read } = gateOver({ maxLimit: 3 });

      expect(await read(5)).toEqual([2, 3, 3, 3, 3]);
    });
  });

  describe("given two outboxes sharing a gate that admits four", () => {
    /** @scenario "Outboxes sharing the gate lease no more than its bound between them" */
    it("grants the second only what the first left, until the first drain settles", async () => {
      const { gate, read } = gateOver();
      await read(3);

      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(3);
      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(1);
      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(0);
      gate.returnBudget({ granted: 3 });
      expect(await gate.leaseBudget({ batchSize: 3 })).toBe(3);
    });
  });

  describe("given a bound that fell after a drain leased", () => {
    /** @scenario "A message leased before the bound fell is handed back" */
    it("refuses the intents past the new bound", async () => {
      const harness = gateOver();
      await harness.read(3);
      expect(await harness.gate.leaseBudget({ batchSize: 4 })).toBe(4);
      expect(harness.gate.tryAcquire()).toBe(true);
      expect(harness.gate.tryAcquire()).toBe(true);

      harness.database.probeMs = 200;
      harness.database.clock += 1_000;
      await harness.gate.leaseBudget({ batchSize: 4 });

      expect(harness.gate.snapshot().limit).toBe(2);
      expect(harness.gate.tryAcquire()).toBe(false);
    });
  });

  describe("given a gate admitting eight and a probe that turns slow", () => {
    /** @scenario "A slow probe halves the bound and then pauses background work" */
    it("goes to four, two and one, then pauses and says so once", async () => {
      const harness = gateOver();
      await harness.read(7);
      harness.database.probeMs = 200;

      expect(await harness.read(5)).toEqual([4, 2, 1, 0, 0]);
      expect(harness.gate.snapshot().paused).toBe(true);
      expect(harness.messages()).toEqual(["Outbox work paused: the database probe reads as busy"]);
      expect(pausedSeconds).toHaveBeenCalledWith({ mode: "enforce", seconds: expect.any(Number) });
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

    it("keeps the grant on offer when the drain it went to found nothing to run", async () => {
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
      harness.gate.returnBudget({ granted: 1 });
      expect(await harness.budget()).toBe(0);
      expect(harness.gate.tryAcquire()).toBe(false);

      harness.database.clock += 30_000;
      expect(await harness.budget()).toBe(1);
    });
  });

  describe("given a gate admitting two and a probe query that fails", () => {
    /** @scenario "A probe that fails reads as busy" */
    it("admits one at once", async () => {
      const harness = gateOver();
      await harness.read(1);
      harness.database.failing = true;

      expect(await harness.budget()).toBe(1);
    });
  });

  describe("given every probe takes the same time, above the floor", () => {
    /** @scenario "A slow link is not mistaken for a busy database" */
    it("keeps growing the bound", async () => {
      const harness = gateOver({ floorMs: 10 });
      harness.database.probeMs = 40;

      expect(await harness.read(4)).toEqual([2, 3, 4, 5]);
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

import { createTestLogger, type TestLogLine } from "@langwatch/test-harness";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DispatchReport } from "../outboxDispatcherService.ts";
import { ProcessOutboxWorker } from "../processOutboxWorker.ts";

function makeLogger() {
  return createTestLogger().logger;
}

function atLevel(lines: TestLogLine[], level: number): TestLogLine[] {
  return lines.filter((line) => line.level === level);
}

function report() {
  return { dispatched: [], retried: [], dead: [], released: [], refused: [], fenced: [] };
}

/** A drain the gate refused one message of: it went back un-attempted. */
function refusedReport(messageKey: string) {
  return { ...report(), released: [messageKey], refused: [messageKey] };
}

/** A drain that leased and dispatched one message: never idle. */
function busyReport() {
  return { ...report(), dispatched: ["message-1"] };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ProcessOutboxWorker", () => {
  describe("given a database pressure gate with no room", () => {
    /** @scenario "A held outbox keeps polling at its base interval" */
    it("leases nothing and asks again every interval, without backing off", async () => {
      vi.useFakeTimers();
      const runOnce = vi.fn().mockResolvedValue(report());
      const leaseBudget = vi.fn().mockResolvedValue(0);
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 100,
        admission: { leaseBudget },
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(450);

      expect(runOnce).not.toHaveBeenCalled();
      expect(leaseBudget).toHaveBeenCalledTimes(5);
      expect(leaseBudget).toHaveBeenCalledWith({ batchSize: 10 });
      await worker.stop();
    });
  });

  describe("given a gate with room for two and a batch size of eight", () => {
    /** @scenario "An outbox leases no more than the gate has room for" */
    it("leases two and drains again at once when both were leased", async () => {
      const runOnce = vi
        .fn()
        .mockResolvedValueOnce({ ...report(), dispatched: ["message-1", "message-2"] })
        .mockResolvedValue(report());
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        batchSize: 8,
        intervalMs: 60_000,
        now: () => 123,
        admission: { leaseBudget: () => Promise.resolve(2) },
      });

      worker.start();
      await vi.waitFor(() => expect(runOnce).toHaveBeenCalledTimes(2));

      expect(runOnce).toHaveBeenNthCalledWith(1, { now: 123, limit: 2 });
      await worker.stop();
    });
  });

  describe("given a gated drain that had a message handed back", () => {
    /** @scenario "A drain with a message handed back waits for the next poll" */
    it("does not lease again at once, and asks again an interval later", async () => {
      vi.useFakeTimers();
      const runOnce = vi
        .fn()
        .mockResolvedValue({ ...refusedReport("message-2"), dispatched: ["message-1"] });
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 100,
        admission: { leaseBudget: () => Promise.resolve(2) },
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(50);
      expect(runOnce).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(runOnce).toHaveBeenCalledTimes(2);
      await worker.stop();
    });
  });

  describe("given a drain that had a message handed back while another drain was asked for", () => {
    /** @scenario "A drain asked for while a message goes back waits for the next poll" */
    it("leaves the request to the next poll", async () => {
      vi.useFakeTimers();
      let settle: (settled: DispatchReport) => void = () => {};
      const runOnce = vi
        .fn()
        .mockImplementationOnce(() => new Promise<DispatchReport>((resolve) => (settle = resolve)))
        .mockResolvedValue(report());
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 100,
        admission: { leaseBudget: () => Promise.resolve(2) },
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(10);
      worker.notify();
      settle(refusedReport("message-1"));
      await vi.advanceTimersByTimeAsync(50);
      expect(runOnce).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(50);
      expect(runOnce).toHaveBeenCalledTimes(2);
      await worker.stop();
    });
  });

  describe("given an abandoned drain that settles while its successor is running", () => {
    /** @scenario "An abandoned drain settling late changes nothing for the drain after it" */
    it("still drains again at once after the successor leased all it could", async () => {
      vi.useFakeTimers();
      const settles: ((settled: DispatchReport) => void)[] = [];
      const runOnce = vi
        .fn()
        .mockImplementation(() => new Promise<DispatchReport>((resolve) => settles.push(resolve)));
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 700,
        stuckDrainTimeoutMs: 1_000,
        admission: { leaseBudget: () => Promise.resolve(2) },
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(runOnce).toHaveBeenCalledTimes(2);

      settles[0]?.(refusedReport("message-1"));
      await vi.advanceTimersByTimeAsync(0);
      settles[1]?.({ ...report(), dispatched: ["message-2", "message-3"] });
      await vi.advanceTimersByTimeAsync(0);
      expect(runOnce).toHaveBeenCalledTimes(3);

      settles[2]?.(report());
      await worker.stop();
    });
  });

  describe("given a worker stopped while the gate's reading is still out", () => {
    /** @scenario "A worker stopped during a reading leases nothing" */
    it("runs no drain when the reading comes back with room", async () => {
      const runOnce = vi.fn().mockResolvedValue(report());
      let answer: (room: number) => void = () => {};
      const leaseBudget = vi.fn(
        () =>
          new Promise<number>((resolve) => {
            answer = resolve;
          }),
      );
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 60_000,
        admission: { leaseBudget },
      });

      worker.start();
      await vi.waitFor(() => expect(leaseBudget).toHaveBeenCalledTimes(1));
      const stopped = worker.stop();
      answer(8);
      await stopped;

      expect(runOnce).not.toHaveBeenCalled();
    });
  });

  it("drains immediately when composition starts it", async () => {
    const runOnce = vi.fn().mockResolvedValue(report());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger: makeLogger(),
      jitter: () => 0,
      batchSize: 25,
      now: () => 123,
    });

    worker.start();
    await vi.waitFor(() => expect(runOnce).toHaveBeenCalledTimes(1));

    expect(runOnce).toHaveBeenCalledWith({ now: 123, limit: 25 });
    await worker.stop();
  });

  it("logs a failed drain and recovers on the next poll", async () => {
    vi.useFakeTimers();
    const { logger, lines } = createTestLogger();
    const failure = new Error("database unavailable");
    const runOnce = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(report());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger,
      jitter: () => 0,
      intervalMs: 100,
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runOnce).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);

    expect(runOnce).toHaveBeenCalledTimes(2);
    // Warning, not error: the drain is retried on the next poll, and the very
    // next assertion is that it recovered.
    expect(atLevel(lines, 40)).toHaveLength(1);
    expect(atLevel(lines, 50)).toHaveLength(0);
    // The Error itself, not its message: a bare string under `error` loses the
    // stack and the log collector drops the field outright (saas#1041).
    expect(atLevel(lines, 40)[0]?.error).toBeTypeOf("object");
    await worker.stop();
  });

  it("never overlaps drains when polling is faster than dispatch", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runOnce = vi
      .fn()
      .mockImplementationOnce(async () => blocked)
      .mockResolvedValue(report());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger: makeLogger(),
      jitter: () => 0,
      intervalMs: 100,
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(runOnce).toHaveBeenCalledTimes(1);

    release();
    await blocked;
    await vi.advanceTimersByTimeAsync(0);
    expect(runOnce).toHaveBeenCalledTimes(2);
    await worker.stop();
  });

  it("drains again immediately when notified during an active drain", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runOnce = vi
      .fn()
      .mockImplementationOnce(async () => blocked)
      .mockResolvedValue(report());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger: makeLogger(),
      jitter: () => 0,
      // Prove notify, rather than the recovery poll, causes the second drain.
      intervalMs: 60_000,
    });

    worker.start();
    expect(runOnce).toHaveBeenCalledTimes(1);
    worker.notify();
    expect(runOnce).toHaveBeenCalledTimes(1);

    release();
    await blocked;
    await vi.advanceTimersByTimeAsync(0);

    expect(runOnce).toHaveBeenCalledTimes(2);
    await worker.stop();
  });

  /** @scenario A never-settling delivery cannot wedge a worker's drain loop */
  it("abandons a drain that never settles and resumes polling", async () => {
    vi.useFakeTimers();
    const { logger, lines } = createTestLogger();
    const never = new Promise<void>(() => undefined);
    const runOnce = vi
      .fn()
      .mockImplementationOnce(async () => never)
      .mockResolvedValue(report());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger,
      jitter: () => 0,
      name: "pilot",
      intervalMs: 100,
      stuckDrainTimeoutMs: 1_000,
    });

    worker.start();
    expect(runOnce).toHaveBeenCalledTimes(1);

    // While the drain hangs, polls only set drainRequested.
    await vi.advanceTimersByTimeAsync(900);
    expect(runOnce).toHaveBeenCalledTimes(1);

    // Past the threshold the watchdog abandons the stuck drain and the next
    // poll (or the pending notification) drains again.
    await vi.advanceTimersByTimeAsync(200);
    expect(runOnce.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(atLevel(lines, 50)).toHaveLength(1);
    await worker.stop();
  });

  it("stops starting drains once too many abandoned ones are still pending", async () => {
    vi.useFakeTimers();
    const { logger, lines } = createTestLogger();
    const never = new Promise<void>(() => undefined);
    const runOnce = vi.fn().mockImplementation(async () => never);
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger,
      jitter: () => 0,
      name: "pilot",
      intervalMs: 100,
      stuckDrainTimeoutMs: 1_000,
    });

    worker.start();
    // One drain abandoned per threshold, each replaced by the next poll,
    // until five are retained and the worker refuses to retain a sixth.
    await vi.advanceTimersByTimeAsync(10_000);

    expect(runOnce).toHaveBeenCalledTimes(5);
    const refusals = atLevel(lines, 50).filter((line) =>
      String(line.msg).includes("refusing to start another"),
    );
    // Said once, not once per poll: the refusal must not flood the logs.
    expect(refusals).toHaveLength(1);
    await worker.stop();
  });

  it("resumes draining when an abandoned drain finally settles", async () => {
    vi.useFakeTimers();
    const releases: (() => void)[] = [];
    const runOnce = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger: makeLogger(),
      jitter: () => 0,
      name: "pilot",
      intervalMs: 100,
      stuckDrainTimeoutMs: 1_000,
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runOnce).toHaveBeenCalledTimes(5);

    // The first hung delivery settles after all, so its slot comes back and
    // polling recovers without a restart.
    releases[0]?.();
    await vi.advanceTimersByTimeAsync(100);

    expect(runOnce).toHaveBeenCalledTimes(6);

    for (const release of releases) release();
    await vi.advanceTimersByTimeAsync(0);
    await worker.stop();
  });

  it("does not abandon a drain that is merely slow but under the threshold", async () => {
    vi.useFakeTimers();
    const { logger, lines } = createTestLogger();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runOnce = vi
      .fn()
      .mockImplementationOnce(async () => blocked)
      .mockResolvedValue(report());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger,
      jitter: () => 0,
      name: "pilot",
      intervalMs: 100,
      stuckDrainTimeoutMs: 10_000,
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(runOnce).toHaveBeenCalledTimes(1);
    expect(atLevel(lines, 50)).toHaveLength(0);

    release();
    await blocked;
    await vi.advanceTimersByTimeAsync(0);
    expect(runOnce).toHaveBeenCalledTimes(2);
    await worker.stop();
  });

  /** @scenario Outbox workers registered together do not poll in lockstep */
  it("phase-shifts the recovery poll by the drawn fraction of one interval", async () => {
    vi.useFakeTimers();
    const runOnce = vi.fn().mockResolvedValue(busyReport());
    const worker = new ProcessOutboxWorker({
      dispatcher: { runOnce },
      logger: makeLogger(),
      intervalMs: 1_000,
      jitter: () => 0.25,
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runOnce).toHaveBeenCalledTimes(1);

    // The unphased worker would have polled here; this one has not armed yet.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runOnce).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(250);
    expect(runOnce).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(runOnce).toHaveBeenCalledTimes(3);
    await worker.stop();
  });

  /** @scenario Outbox workers registered together do not poll in lockstep */
  it("draws a distinct phase per worker by default", () => {
    vi.useFakeTimers();
    const draw = vi.spyOn(Math, "random").mockReturnValueOnce(0.1).mockReturnValueOnce(0.8);
    const { logger, lines } = createTestLogger();
    const workers = [0, 1].map(
      () =>
        new ProcessOutboxWorker({
          dispatcher: { runOnce: vi.fn().mockResolvedValue(report()) },
          logger,
          intervalMs: 1_000,
        }),
    );

    for (const worker of workers) worker.start();

    const phases = atLevel(lines, 30)
      .filter((line) => "phaseMs" in line)
      .map((line) => line.phaseMs);
    expect(phases).toEqual([100, 800]);
    draw.mockRestore();
  });

  describe("given a drain whose delivery runs for an hour", () => {
    const stuckDrainTimeoutMs = 10 * 60_000;
    const renewEveryMs = 40_000;

    /** A dispatcher whose one delivery runs until `finish`, renewing for `renewForMs`. */
    function renewingDispatcher({ renewForMs }: { renewForMs: number }) {
      const startedAt = Date.now();
      let lastProgress = startedAt;
      const renewals = setInterval(() => {
        if (Date.now() - startedAt <= renewForMs) lastProgress = Date.now();
      }, renewEveryMs);
      let settle: () => void = () => undefined;
      const delivery = new Promise<DispatchReport>((resolve) => {
        settle = () => resolve(busyReport());
      });
      return {
        dispatcher: {
          runOnce: vi
            .fn()
            .mockImplementationOnce(async () => delivery)
            .mockResolvedValue(report()),
          lastProgressAt: () => lastProgress,
        },
        finish: () => {
          clearInterval(renewals);
          settle();
        },
      };
    }

    function startWorker(dispatcher: ReturnType<typeof renewingDispatcher>["dispatcher"]) {
      const { logger, lines } = createTestLogger();
      const worker = new ProcessOutboxWorker({
        dispatcher,
        logger,
        jitter: () => 0,
        intervalMs: 1_000,
        stuckDrainTimeoutMs,
      });
      worker.start();
      return { worker, lines };
    }

    /** @scenario "A drain still renewing its lease is never taken for stuck" */
    it("raises no stuck-drain alarm while the drain keeps renewing its lease", async () => {
      vi.useFakeTimers();
      const { dispatcher, finish } = renewingDispatcher({ renewForMs: Infinity });
      const { worker, lines } = startWorker(dispatcher);

      await vi.advanceTimersByTimeAsync(60 * 60_000);

      expect(atLevel(lines, 50)).toEqual([]);
      expect(dispatcher.runOnce).toHaveBeenCalledTimes(1);
      finish();
      await worker.stop();
    });

    /** @scenario "A drain still renewing its lease is never taken for stuck" */
    it("abandons the drain once it stops renewing for the threshold", async () => {
      vi.useFakeTimers();
      const { dispatcher, finish } = renewingDispatcher({ renewForMs: 30 * 60_000 });
      const { worker, lines } = startWorker(dispatcher);

      await vi.advanceTimersByTimeAsync(30 * 60_000 + stuckDrainTimeoutMs - renewEveryMs);
      const beforeThreshold = atLevel(lines, 50).length;
      await vi.advanceTimersByTimeAsync(renewEveryMs + 1_000);

      expect(beforeThreshold).toBe(0);
      expect(atLevel(lines, 50)).toHaveLength(1);
      expect(dispatcher.runOnce.mock.calls.length).toBeGreaterThanOrEqual(2);
      finish();
      await worker.stop();
    });
  });

  describe("given drains that lease nothing", () => {
    /** @scenario "An idle outbox worker backs off its recovery poll until notified" */
    it("doubles the interval after each empty poll, up to the ceiling", async () => {
      vi.useFakeTimers();
      const runOnce = vi.fn().mockResolvedValue(report());
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 1_000,
        maxIdleIntervalMs: 16_000,
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(0);
      const pollTimes: number[] = [];
      for (let elapsed = 0; elapsed < 50_000; elapsed += 250) {
        const before = runOnce.mock.calls.length;
        await vi.advanceTimersByTimeAsync(250);
        if (runOnce.mock.calls.length > before) pollTimes.push(elapsed + 250);
      }

      // The start drain and the phase-shifted first poll are both idle; each poll after that
      // is armed once its drain settled, so every gap already carries that drain's doubling.
      expect(pollTimes).toEqual([1_000, 5_000, 13_000, 29_000, 45_000]);
      await worker.stop();
    });

    /** @scenario "An idle outbox worker backs off its recovery poll until notified" */
    it("drains at once on notify and polls at the base interval again", async () => {
      vi.useFakeTimers();
      const runOnce = vi.fn().mockResolvedValue(report());
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 1_000,
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(20_000);
      const backedOff = runOnce.mock.calls.length;

      runOnce.mockResolvedValueOnce(busyReport());
      worker.notify();
      await vi.advanceTimersByTimeAsync(0);
      expect(runOnce).toHaveBeenCalledTimes(backedOff + 1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(runOnce).toHaveBeenCalledTimes(backedOff + 2);
      await worker.stop();
    });

    /** @scenario "An idle outbox worker backs off its recovery poll until notified" */
    it("returns to the base interval once a poll leases a message", async () => {
      vi.useFakeTimers();
      const runOnce = vi.fn().mockResolvedValue(report());
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 1_000,
        maxIdleIntervalMs: 8_000,
      });

      worker.start();
      // Drains at 0s, 1s and 5s; the last settles idle and arms the next 8s out, for 13s.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(runOnce).toHaveBeenCalledTimes(3);

      runOnce.mockResolvedValueOnce(busyReport());
      await vi.advanceTimersByTimeAsync(8_000);
      expect(runOnce).toHaveBeenCalledTimes(4);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(runOnce).toHaveBeenCalledTimes(5);
      await worker.stop();
    });

    /** @scenario "An idle outbox worker backs off its recovery poll until notified" */
    it("drains again at once after a full batch, and waits a poll after a partial one", async () => {
      vi.useFakeTimers();
      const fullBatch = { ...report(), dispatched: ["message-1", "message-2"] };
      const runOnce = vi
        .fn()
        .mockResolvedValueOnce(fullBatch)
        .mockResolvedValueOnce(fullBatch)
        .mockResolvedValueOnce(busyReport())
        .mockResolvedValue(report());
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 1_000,
        batchSize: 2,
      });

      worker.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(runOnce).toHaveBeenCalledTimes(3);

      await vi.advanceTimersByTimeAsync(999);
      expect(runOnce).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(runOnce).toHaveBeenCalledTimes(4);
      await worker.stop();
    });

    /** @scenario "An idle outbox worker backs off its recovery poll until notified" */
    it("measures the next poll from when a slow drain settles, not from when it fired", async () => {
      vi.useFakeTimers();
      const runOnce = vi.fn(
        () =>
          new Promise<ReturnType<typeof report>>((resolve) =>
            setTimeout(() => resolve(report()), 500),
          ),
      );
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 1_000,
      });

      worker.start();
      // Drains at 0s and 1s, both idle; the second settles at 1.5s with the interval at 4s.
      await vi.advanceTimersByTimeAsync(5_499);
      expect(runOnce).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      expect(runOnce).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(500);
      await worker.stop();
    });

    /** @scenario "An idle outbox worker backs off its recovery poll until notified" */
    it("backs off while drains fail instead of polling at the base interval", async () => {
      vi.useFakeTimers();
      const runOnce = vi.fn().mockRejectedValue(new Error("database unavailable"));
      const worker = new ProcessOutboxWorker({
        dispatcher: { runOnce },
        logger: makeLogger(),
        jitter: () => 0,
        intervalMs: 1_000,
      });

      worker.start();
      // Failed drains at 0s, 1s and 5s; the next is armed 8s out, for 13s.
      await vi.advanceTimersByTimeAsync(12_999);
      expect(runOnce).toHaveBeenCalledTimes(3);

      await vi.advanceTimersByTimeAsync(1);
      expect(runOnce).toHaveBeenCalledTimes(4);
      await worker.stop();
    });
  });
});

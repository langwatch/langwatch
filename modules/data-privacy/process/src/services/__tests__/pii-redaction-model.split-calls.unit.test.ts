import { ConcurrencyLimiter } from "@langwatch/limiter";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
  PII_REDACTION_MODEL_TIMEOUT_MS,
  PII_REDACTION_STEP_DEADLINE_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import { PiiModelExchangeService } from "../pii-model-exchange.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import {
  flush,
  heldStepDeadline,
  metrics,
  planSpanCalls,
  setup,
} from "./pii-redaction-model.split-setup.fixture.ts";
import { type FakeTurn, fakePiiModel, filler } from "./pii-redaction-split.fixture.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The thrown redaction failure for `reason`, by name and reason, never by message. */
const failedAs = (reason: string) => ({ name: "PiiModelRedactionFailed", reason });

/** A slot limiter with every slot taken by another task until `free` is called. */
function takenSlots({ maxConcurrent, maxQueued }: { maxConcurrent: number; maxQueued: number }) {
  const slots = new ConcurrencyLimiter({ maxConcurrent, maxQueued });
  const frees: (() => void)[] = [];
  const holders = Array.from({ length: maxConcurrent }, () =>
    slots.run({ task: () => new Promise<void>((done) => frees.push(done)) }),
  );
  const free = async () => {
    for (const done of frees) done();
    await Promise.all(holders);
  };
  return { slots, free };
}

describe("PiiRedactionModelService, running a split span's calls (ADR-207)", () => {
  /** @scenario "One failed split call fails the whole span and nothing is stored unmasked" */
  it("fails the step at once when one call fails while the other is still running", async () => {
    const { clear, splitModel, priced } = setup({ turns: ["hold", "fail"] });

    await expect(clear([filler(12_000)])).rejects.toMatchObject(failedAs("error"));

    expect(splitModel.calls).toHaveLength(2);
    expect(priced).toEqual([]);
  });

  /** @scenario "One failed split call fails the whole span and nothing is stored unmasked" */
  it.each([
    { cause: "throttled", turns: ["answer", "throttle"] as FakeTurn[] },
    { cause: "timeout", turns: ["answer", "hold"] as FakeTurn[] },
  ])("fails the step as $cause when one call is $cause", async ({ cause, turns }) => {
    vi.useFakeTimers();
    const { clear, priced } = setup({ turns });
    const clearing = clear([filler(12_000)]);
    clearing.catch(() => void 0);

    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);

    await expect(clearing).rejects.toMatchObject(failedAs(cause));
    expect(priced).toEqual([]);
  });

  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("waits while every slot is taken and sends its calls once the slots free", async () => {
    vi.useFakeTimers();
    const { slots, free } = takenSlots({ maxConcurrent: 2, maxQueued: 100 });
    const text = filler(12_000);
    const { clear, splitModel, priced } = setup({ slots });
    const clearing = clear([text]);
    await flush();
    expect(splitModel.calls).toEqual([]);

    await free();
    await flush();

    expect(await clearing).toEqual([null]);
    expect(splitModel.calls).toHaveLength(planSpanCalls([text]).length);
    expect(priced).toHaveLength(1);
  });

  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("fails as timeout at the step's five-minute deadline, calling nothing, the breaker untouched", async () => {
    vi.useFakeTimers();
    const deadline = heldStepDeadline();
    const { slots, free } = takenSlots({ maxConcurrent: 2, maxQueued: 100 });
    const { clear, splitModel, failures } = setup({ slots });
    const clearing = clear([filler(12_000)]);
    clearing.catch(() => void 0);
    await flush();

    deadline.expire();

    await expect(clearing).rejects.toMatchObject(failedAs("timeout"));
    expect(deadline.asked).toEqual([PII_REDACTION_STEP_DEADLINE_MS]);
    expect(splitModel.calls).toEqual([]);
    vi.restoreAllMocks();
    await free();
    await expect(clear([filler(12_000)])).resolves.toEqual([null]);
    expect(failures).toEqual(["timeout"]);
  });

  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("fails as busy, calling nothing, when the slot queue is full", async () => {
    vi.useFakeTimers();
    const { slots, free } = takenSlots({ maxConcurrent: 2, maxQueued: 0 });
    const { clear, splitModel, failures } = setup({ slots });

    await expect(clear([filler(9_000)])).rejects.toMatchObject(failedAs("busy"));

    expect(splitModel.calls).toEqual([]);
    expect(failures).toEqual(["busy"]);
    await free();
  });

  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("runs at most six calls of a process at once by default", async () => {
    vi.useFakeTimers();
    const model = fakePiiModel({ planted: [], turns: Array<FakeTurn>(20).fill("hold") });
    const splitCalls = PiiRedactionSplitCallsService.create({
      model: PiiModelExchangeService.create({ channel: model.channel, metrics, timeoutMs: 60_000 }),
    });
    const text = filler(40_000);
    const calls = planSpanCalls([text]);
    const deadline = new AbortController();
    const running = splitCalls.runQueued({
      input: { texts: [text] },
      calls,
      deadline: deadline.signal,
      onUnavailable: () => undefined,
    });
    await flush();

    expect(calls.length).toBeGreaterThan(6);
    expect(model.inFlight()).toBe(6);
    while (model.held.length > 0) {
      model.held.shift()?.release();
      await flush();
    }
    expect((await running).kind).toBe("answered");
    expect(model.maxInFlight()).toBe(6);
    expect(model.calls).toHaveLength(calls.length);
  });

  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("runs two calls at once on two slots and sends each planned piece exactly once", async () => {
    vi.useFakeTimers();
    const text = filler(18_000);
    const { clear, splitModel } = setup({ turns: Array<FakeTurn>(8).fill("hold") });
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

  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("runs its pieces one after another on the one slot left free", async () => {
    vi.useFakeTimers();
    const slots = new ConcurrencyLimiter({ maxConcurrent: 2, maxQueued: 100 });
    let freeTheSlot: () => void = () => undefined;
    const taken = slots.run({ task: () => new Promise<void>((done) => (freeTheSlot = done)) });
    const { clear, splitModel } = setup({ slots, turns: Array<FakeTurn>(4).fill("hold") });
    const long = filler(8_001);
    const clearing = clear([long]);
    await flush();

    while (splitModel.held.length > 0) {
      expect(splitModel.inFlight()).toBe(1);
      splitModel.held.shift()?.release();
      await flush();
    }
    await clearing;

    expect(splitModel.maxInFlight()).toBe(1);
    expect(splitModel.calls).toEqual(
      planSpanCalls([long]).map((call) => call.pieces.map((p) => long.slice(p.start, p.end))),
    );
    freeTheSlot();
    await taken;
  });

  /** @scenario "An aborted split call holds its slot until the model's own deadline has passed" */
  it("counts an aborted call's slot as taken until 60 seconds after it started", async () => {
    vi.useFakeTimers();
    const slots = new ConcurrencyLimiter({ maxConcurrent: 2, maxQueued: 100 });
    const { clear } = setup({ slots, turns: ["hold", { slowMs: 30_000 }, "hold"] });
    const clearing = clear([filler(8_001)]);
    clearing.catch(() => void 0);

    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
    await expect(clearing).rejects.toMatchObject(failedAs("timeout"));
    expect(slots.stats().inFlight).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(slots.stats().inFlight).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(slots.stats().inFlight).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(slots.stats().inFlight).toBe(0);
  });

  /** @scenario "A split call's timeout or throttle never stops short batches reaching the model" */
  it.each([
    { cause: "throttled", turns: ["throttle", "answer"] as FakeTurn[], opensAtMs: 0 },
    { cause: "timeout", turns: ["hold", "hold"] as FakeTurn[], opensAtMs: 50_000 },
  ])(
    "keeps short batches on the model for two minutes after a split call is $cause",
    async ({ cause, turns, opensAtMs }) => {
      vi.useFakeTimers();
      const { clear, single, splitModel, failures } = setup({ turns });
      const first = clear([filler(9_000)]);
      first.catch(() => void 0);
      await vi.advanceTimersByTimeAsync(opensAtMs);
      await expect(first).rejects.toMatchObject(failedAs(cause));
      const splitCalls = splitModel.calls.length;

      await clear([filler(2_000)]);
      expect(single.calls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS - 1);
      await expect(clear([filler(9_000)])).rejects.toMatchObject(failedAs("breaker_open"));
      expect(splitModel.calls).toHaveLength(splitCalls);
      expect(failures.at(-1)).toBe("breaker_open");

      await vi.advanceTimersByTimeAsync(1);
      await clear([filler(9_000)]);
      expect(splitModel.calls.length).toBeGreaterThan(splitCalls);
    },
  );

  /** @scenario "A split call's timeout or throttle never stops short batches reaching the model" */
  it("leaves the split breaker shut after a refusal", async () => {
    const { clear, splitModel } = setup({ turns: ["fail"] });
    await expect(clear([filler(9_000)])).rejects.toMatchObject(failedAs("error"));
    const splitCalls = splitModel.calls.length;

    await clear([filler(9_000)]);

    expect(splitModel.calls.length).toBeGreaterThan(splitCalls);
  });
});

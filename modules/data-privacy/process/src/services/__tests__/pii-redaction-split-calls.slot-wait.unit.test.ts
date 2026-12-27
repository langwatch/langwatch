/**
 * @vitest-environment node
 * How long each model call waited for a slot, recorded by context and how the wait ended.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SplittingPiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import { PII_REDACTION_MODEL_SPAN_DEADLINE_MS } from "../../rules/pii-redaction-model.rules.ts";
import { planEvaluationText } from "../../rules/pii-redaction-split.rules.ts";
import type { PiiSlotWait } from "../pii-analysis-metrics-otel.service.ts";
import { PiiEvaluationAttemptsService } from "../pii-evaluation-attempts.service.ts";
import { PiiRedactionModelBreakersService } from "../pii-redaction-model-breakers.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";
import {
  flush,
  metrics,
  planSpanCalls,
  presidioAnswer,
  setup,
  slotWaitsInto,
} from "./pii-redaction-model.split-setup.fixture.ts";
import { filler } from "./pii-redaction-split.fixture.ts";

const TEN_MINUTES_MS = 10 * 60_000;

/** Two split slots, both held by other work until `free` lets one go. */
function takenSlots() {
  const slots = new ConcurrencyLimiter({ maxConcurrent: 2, maxQueued: 100 });
  const holders: (() => void)[] = [];
  for (let slot = 0; slot < 2; slot++) {
    void slots.run({ task: () => new Promise<void>((done) => holders.push(done)) });
  }
  return { slots, free: () => holders.shift()?.() };
}

/** An evaluator check's calls over `slots`, its slot waits kept in `waits`. */
function checkOver(slots: ConcurrencyLimiter) {
  const waits: PiiSlotWait[] = [];
  const channel: SplittingPiiRedactionModelChannel = {
    splits: true,
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => ({
      kind: "detected",
      results: request.texts.map((text) => ({
        status: "processed" as const,
        raw_response: { results: [], anonymized: text },
      })),
    }),
  };
  const breakers = PiiRedactionModelBreakersService.create({ now: () => Date.now() });
  const model = PiiRedactionModelCallsService.create({ presidio: channel, metrics, timeoutMs: 60_000 });
  const attempts = PiiEvaluationAttemptsService.create({
    model,
    splitCalls: PiiRedactionSplitCallsService.create({
      model,
      breakers,
      metrics: { modelPressure: () => undefined, slotWaitStarted: slotWaitsInto(waits) },
      checkSlots: slots,
    }),
  });
  const text = filler(12_000);
  const plan = planEvaluationText({ text, splitting: true });
  if (plan.kind !== "split") throw new Error("expected a split plan");
  const check = (deadline: AbortSignal) =>
    attempts.split({
      input: { projectId: "project-1", text, entities: ["email_address"], minThreshold: 0.5 },
      calls: plan.calls,
      deadline,
    });
  return { check, breakers, calls: plan.calls, waits };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("given a model call that waits for a slot", () => {
  /** @scenario "Each split or check call records how long it queued for a slot" */
  it("records one wait of ten minutes for a split call granted a slot freed then", async () => {
    const { slots, free } = takenSlots();
    const { clear, slotWaits } = setup({ slots });
    const text = filler(9_000);
    const planned = planSpanCalls([text]).length;
    const clearing = clear([text]);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS);
    expect(slotWaits).toEqual([]);

    free();
    await flush();
    await clearing;

    // The first call waited the ten minutes; the span's next calls queue behind it on that slot.
    expect(slotWaits).toHaveLength(planned);
    expect(slotWaits[0]).toEqual({
      context: "split",
      outcome: "granted",
      waitedMs: TEN_MINUTES_MS,
    });
    expect(
      slotWaits.every(({ context, outcome }) => context === "split" && outcome === "granted"),
    ).toBe(true);
  });

  /** @scenario "Each split or check call records how long it queued for a slot" */
  it("records a wait of 0 ms for every call that finds a free slot", async () => {
    const { clear, slotWaits } = setup();
    const text = filler(40_000);
    const planned = planSpanCalls([text]).length;
    expect(planned).toBeGreaterThan(1);

    await clear([text]);

    expect(slotWaits).toHaveLength(planned);
    for (const wait of slotWaits) {
      expect(wait).toEqual({ context: "split", outcome: "granted", waitedMs: 0 });
    }
  });

  /** @scenario "Each split or check call records how long it queued for a slot" */
  it("records an evaluator check's wait for the context check", async () => {
    const { check, calls, waits } = checkOver(
      new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 }),
    );

    const outcome = await check(new AbortController().signal);

    expect(outcome.kind).toBe("answered");
    expect(waits).toHaveLength(calls.length);
    expect(waits.every((wait) => wait.context === "check" && wait.outcome === "granted")).toBe(
      true,
    );
  });
});

describe("given a model call whose wait ends without a slot", () => {
  /** @scenario "A wait that ends without a slot still records how long it waited" */
  it("records the 15 minutes with the outcome timeout when the span's deadline passes", async () => {
    const { slots } = takenSlots();
    const { clear, presidio, slotWaits } = setup({ slots });
    presidio.answerWith(presidioAnswer(1));
    const clearing = clear([filler(9_000)]);

    await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
    await clearing;

    // One wait per worker the span runs, both still queued at the deadline.
    const timedOut = {
      context: "split",
      outcome: "timeout",
      waitedMs: PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
    };
    expect(slotWaits).toEqual([timedOut, timedOut]);
  });

  /** @scenario "A wait that ends without a slot still records how long it waited" */
  it("records the outcome abandoned when the breaker opens while the call waits", async () => {
    const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 });
    void slots.run({ task: () => new Promise<void>(() => undefined) });
    const { check, breakers, waits } = checkOver(slots);
    const running = check(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_000);

    breakers.open("check");

    expect((await running).kind).toBe("failed");
    expect(waits).toEqual([{ context: "check", outcome: "abandoned", waitedMs: 5_000 }]);
  });

  /** @scenario "A wait that ends without a slot still records how long it waited" */
  it("records no wait for a call a full slot queue refuses", async () => {
    const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 0 });
    void slots.run({ task: () => new Promise<void>(() => undefined) });
    const { check, waits } = checkOver(slots);

    const outcome = await check(new AbortController().signal);

    expect(outcome).toMatchObject({ kind: "failed", reason: "busy" });
    expect(waits).toEqual([]);
  });
});

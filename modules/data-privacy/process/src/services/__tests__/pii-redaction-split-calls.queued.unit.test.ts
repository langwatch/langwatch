/**
 * @vitest-environment node
 * An evaluator text's split calls waiting for split slots (ADR-213): a busy process delays the
 * check until the caller's deadline instead of failing it.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { beforeEach, describe, expect, it } from "vitest";

import type { SplittingPresidioChannel } from "../../channels/presidio.channel.ts";
import { planEvaluationText } from "../../rules/pii-redaction-split.rules.ts";
import { PiiEvaluationAttemptsService } from "../pii-evaluation-attempts.service.ts";
import { PiiRedactionModelBreakersService } from "../pii-redaction-model-breakers.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { PresidioRedactionService } from "../presidio-redaction.service.ts";
import { metrics } from "./pii-redaction-model.split-setup.fixture.ts";
import { filler } from "./pii-redaction-split.fixture.ts";

const TEXT = filler(12_000);

/** Lets every pending promise and zero-delay timer run. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** Split calls over one slot another task holds (unless `held` is false) until `free`. */
function busyProcess({
  maxQueued = 100,
  held = true,
}: { maxQueued?: number; held?: boolean } = {}) {
  const sent: PiiDetectionRequest[] = [];
  const channel: SplittingPresidioChannel = {
    splits: true,
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => {
      sent.push(request);
      return {
        kind: "detected",
        results: request.texts.map((text) => ({
          status: "processed" as const,
          raw_response: { results: [], anonymized: text },
        })),
      };
    },
  };
  const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued });
  let release: () => void = () => undefined;
  const holder = held
    ? slots.run({ task: () => new Promise<void>((done) => (release = done)) })
    : Promise.resolve();
  const splitCalls = PiiRedactionSplitCallsService.create({
    model: PresidioRedactionService.create({ presidio: channel, metrics, timeoutMs: 60_000 }),
    slots,
  });
  const plan = planEvaluationText({ text: TEXT });
  if (plan.kind !== "split") throw new Error("expected a split plan");
  const free = async () => {
    release();
    await holder;
  };
  return { splitCalls, calls: plan.calls, sent, free };
}

describe("PiiRedactionSplitCallsService.runQueued, an evaluator text waiting for split slots", () => {
  let process: ReturnType<typeof busyProcess>;
  let deadline: AbortController;
  let unavailable: number;

  beforeEach(() => {
    process = busyProcess();
    deadline = new AbortController();
    unavailable = 0;
  });

  let breakerAdmits: boolean;

  const check = () =>
    process.splitCalls.runQueued({
      input: { texts: [TEXT], piiRedactionLevel: "STRICT" },
      calls: process.calls,
      deadline: deadline.signal,
      onUnavailable: () => (unavailable += 1),
      mayCall: () => breakerAdmits,
    });

  beforeEach(() => {
    breakerAdmits = true;
  });

  /** @scenario "A call never sends while the breaker that admitted it has since opened" */
  it("fails as breaker_open, calling nothing, when the breaker opened while it waited", async () => {
    const running = check();
    await flush();

    breakerAdmits = false;
    await process.free();
    const outcome = await running;
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "breaker_open" });
    expect(process.sent).toEqual([]);
    expect(unavailable).toBe(0);
  });

  /** @scenario "A call never sends while the breaker that admitted it has since opened" */
  it("stops as breaker_open after its first call when another span opens the breaker", async () => {
    process = busyProcess({ held: false });
    expect(process.calls.length).toBeGreaterThan(1);
    let asked = 0;

    const outcome = await process.splitCalls.runQueued({
      input: { texts: [TEXT], piiRedactionLevel: "STRICT" },
      calls: process.calls,
      deadline: deadline.signal,
      onUnavailable: () => (unavailable += 1),
      mayCall: () => (asked += 1) === 1,
    });
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "breaker_open" });
    expect(process.sent).toHaveLength(1);
    expect(asked).toBe(2);
  });

  /** @scenario "A long check cut by a full queue after a call went out is not retried" */
  it("fails as busy and says a call went out when the queue fills after the first one", async () => {
    process = busyProcess({ maxQueued: 0, held: false });

    const outcome = await check();
    await flush();

    expect(outcome).toMatchObject({ kind: "failed", reason: "busy", dispatched: true });
    expect(process.sent).toHaveLength(1);
  });

  /** @scenario "A long check waits for a split slot while the process is busy" */
  it("waits while every slot is taken and answers once a slot is freed", async () => {
    const running = check();
    await flush();
    expect(process.sent).toEqual([]);

    await process.free();
    const outcome = await running;

    expect(outcome.kind).toBe("answered");
    expect(process.sent).toHaveLength(process.calls.length);
  });

  /** @scenario "A long check still waiting at the caller's deadline fails as a timeout" */
  it("fails as deadline, calling nothing, when the caller's deadline passes while it waits", async () => {
    const running = check();
    await flush();

    deadline.abort();
    const outcome = await running;
    await process.free();
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "deadline" });
    expect(process.sent).toEqual([]);
    expect(unavailable).toBe(0);
  });

  it("fails as busy, calling nothing and blaming nothing on the model, when the queue is full", async () => {
    process = busyProcess({ maxQueued: 0 });

    const outcome = await check();
    await process.free();
    await flush();

    expect(outcome).toMatchObject({ kind: "failed", reason: "busy", dispatched: false });
    expect(process.sent).toEqual([]);
    expect(unavailable).toBe(0);
  });
});

describe("PiiEvaluationAttemptsService.split, one try of a long evaluator check", () => {
  const CHECK = {
    projectId: "project-1",
    text: TEXT,
    entities: ["email_address"],
    minThreshold: 0.5,
  };

  const tryOn = (process: ReturnType<typeof busyProcess>) => {
    const breakers = PiiRedactionModelBreakersService.create({ now: () => 0 });
    const attempts = PiiEvaluationAttemptsService.create({
      model: PresidioRedactionService.create({
        presidio: { detect: async () => ({ kind: "not_configured" }) },
        metrics,
        timeoutMs: 60_000,
      }),
      splitCalls: process.splitCalls,
      breakers,
    });
    const tried = attempts.split({
      input: CHECK,
      calls: process.calls,
      deadline: new AbortController().signal,
      admission: { kind: "call" },
    });
    return { breakers, tried };
  };

  /** @scenario "A long check cut by a full queue after a call went out is not retried" */
  it("is retried after a full queue only when no call went out", async () => {
    const idle = busyProcess({ maxQueued: 0, held: false });
    const busy = busyProcess({ maxQueued: 0 });

    const partial = await tryOn(idle).tried;
    const untouched = await tryOn(busy).tried;
    await busy.free();

    expect(partial).toMatchObject({ kind: "failed", reason: "busy", verdict: "unblamed" });
    expect(untouched).toMatchObject({ kind: "failed", reason: "busy", verdict: "untried" });
  });

  /** @scenario "A call never sends while the breaker that admitted it has since opened" */
  it("fails as breaker_open without a call when the split breaker opened while it waited", async () => {
    const process = busyProcess();
    const { breakers, tried } = tryOn(process);
    await flush();

    breakers.open("split");
    await process.free();

    expect(await tried).toMatchObject({
      kind: "failed",
      reason: "breaker_open",
      verdict: "unblamed",
    });
    expect(process.sent).toEqual([]);
  });
});

describe("PiiRedactionSplitCallsService.attempt, one try of a long redaction span", () => {
  /** @scenario "A call never sends while the breaker that admitted it has since opened" */
  it("sends nothing when the breaker no longer admits it once its slots are free", async () => {
    const process = busyProcess();
    let breakerAdmits = true;
    const tried = process.splitCalls.attempt({
      input: { texts: [TEXT], piiRedactionLevel: "STRICT" },
      calls: process.calls,
      onWait: () => undefined,
      onLateUnavailable: () => undefined,
      mayCall: () => breakerAdmits,
    });
    await flush();

    breakerAdmits = false;
    await process.free();

    expect(await tried).toMatchObject({
      kind: "failed",
      reason: "breaker_open",
      verdict: "unblamed",
    });
    expect(process.sent).toEqual([]);
  });
});

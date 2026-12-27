/**
 * @vitest-environment node
 * A cut evaluator text's calls over the checks' slots (ADR-213): a busy process delays the check
 * until the caller's deadline, and an open breaker fails it at once.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { beforeEach, describe, expect, it } from "vitest";

import type { SplittingPiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import { MODEL_CALL_RULES } from "../../rules/pii-redaction-model.rules.ts";
import { planEvaluationText } from "../../rules/pii-redaction-split.rules.ts";
import { PiiEvaluationAttemptsService } from "../pii-evaluation-attempts.service.ts";
import { PiiRedactionModelBreakersService } from "../pii-redaction-model-breakers.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";
import { metrics } from "./pii-redaction-model.split-setup.fixture.ts";
import { filler } from "./pii-redaction-split.fixture.ts";

const TEXT = filler(12_000);
const CHECK = {
  projectId: "project-1",
  text: TEXT,
  entities: ["email_address"],
  minThreshold: 0.5,
};

/** Lets every pending promise and zero-delay timer run. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** Checks over one slot another task holds (unless `held` is false) until `free`. */
function busyProcess({
  maxQueued = 100,
  held = true,
  now = () => 0,
  onSend = () => undefined,
}: {
  maxQueued?: number;
  held?: boolean;
  now?: () => number;
  /** Runs as each call starts, which waits for it. */
  onSend?: (sent: number, request: PiiDetectionRequest) => unknown;
} = {}) {
  const sent: PiiDetectionRequest[] = [];
  const channel: SplittingPiiRedactionModelChannel = {
    splits: true,
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => {
      sent.push(request);
      await onSend(sent.length, request);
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
  const breakers = PiiRedactionModelBreakersService.create({ now });
  const model = PiiRedactionModelCallsService.create({ presidio: channel, metrics, timeoutMs: 60_000 });
  const attempts = PiiEvaluationAttemptsService.create({
    model,
    splitCalls: PiiRedactionSplitCallsService.create({
      model,
      breakers,
      metrics: { modelPressure: () => undefined, slotWaitStarted: () => () => undefined },
      checkSlots: slots,
    }),
  });
  const plan = planEvaluationText({ text: TEXT, splitting: true });
  if (plan.kind !== "split") throw new Error("expected a split plan");
  const { calls } = plan;
  const free = async () => {
    release();
    await holder;
  };
  const check = (deadline: AbortSignal) => attempts.split({ input: CHECK, calls, deadline });
  return { check, breakers, calls, sent, free };
}

describe("given a long evaluator text waiting for a slot", () => {
  let process: ReturnType<typeof busyProcess>;
  let deadline: AbortController;

  beforeEach(() => {
    process = busyProcess();
    deadline = new AbortController();
  });

  /** @scenario "A long check waits for a slot while the process is busy" */
  it("waits while every slot is taken and answers once a slot is freed", async () => {
    const running = process.check(deadline.signal);
    await flush();
    expect(process.sent).toEqual([]);

    await process.free();

    expect((await running).kind).toBe("answered");
    expect(process.sent).toHaveLength(process.calls.length);
  });

  /** @scenario "A long check still waiting at the caller's deadline fails as a timeout" */
  /** @scenario "A call that was never made gives its reservation back" */
  it("fails as a timeout, calling nothing, when the caller's deadline passes while it waits", async () => {
    const running = process.check(deadline.signal);
    await flush();

    deadline.abort();
    const outcome = await running;
    await process.free();
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "timeout", retried: false, unsent: true });
    expect(process.sent).toEqual([]);
    expect(process.breakers.admit("check")).toEqual({ kind: "call" });
  });

  /** @scenario "A cut check never waits for an open breaker" */
  it("fails as breaker_open without waiting for a slot when the breaker is already open", async () => {
    process.breakers.open("check");

    const outcome = await process.check(deadline.signal);

    expect(outcome).toEqual({
      kind: "failed",
      reason: "breaker_open",
      retried: false,
      unsent: true,
    });
    await process.free();
    await flush();
    expect(process.sent).toEqual([]);
  });

  /** @scenario "A cut check never waits for an open breaker" */
  it("fails as breaker_open while every slot is still taken when the breaker opens", async () => {
    const running = process.check(deadline.signal);
    await flush();

    process.breakers.open("check");

    expect(await running).toEqual({
      kind: "failed",
      reason: "breaker_open",
      retried: false,
      unsent: true,
    });
    await process.free();
    await flush();
    expect(process.sent).toEqual([]);
  });

  /** @scenario "A cut check never waits for an open breaker" */
  it("stops as breaker_open after its first call when other calls open the breaker", async () => {
    process = busyProcess({
      held: false,
      onSend: (sent) => sent === 1 && process.breakers.open("check"),
    });
    expect(process.calls.length).toBeGreaterThan(1);

    const outcome = await process.check(deadline.signal);
    await flush();

    expect(outcome).toEqual({
      kind: "failed",
      reason: "breaker_open",
      retried: false,
      callDurationsMs: [expect.any(Number)],
    });
    expect(process.sent).toHaveLength(1);
  });

  /** @scenario "A piece that failed before the breaker opened names its own failure" */
  it("fails by the piece's own failure when the breaker then refuses its retry", async () => {
    process = busyProcess({
      held: false,
      onSend: () => {
        process.breakers.open("check");
        throw new DOMException("Request aborted", "AbortError");
      },
    });

    const outcome = await process.check(deadline.signal);

    expect(outcome).toMatchObject({ kind: "failed", reason: "timeout", retried: false });
    expect(process.sent).toHaveLength(1);
  });

  /** @scenario "Throttles never open the breakers of checks" */
  it("gives the probe back when it is throttled, so its next try closes the breaker", async () => {
    let clock = 0;
    process = busyProcess({
      held: false,
      now: () => clock,
      onSend: (sent) => {
        if (sent > 1) return;
        const throttled = new Error("Rate exceeded");
        throttled.name = "TooManyRequestsException";
        throw throttled;
      },
    });
    process.breakers.open("check");
    clock += MODEL_CALL_RULES.check.coolDownMs;

    const outcome = await process.check(deadline.signal);

    expect(outcome).toMatchObject({ kind: "answered", retried: true });
    expect(process.sent[1]?.texts).toEqual(process.sent[0]?.texts);
    expect(process.breakers.admit("check")).toEqual({ kind: "call" });
  });

  /** @scenario "A probe its caller's deadline ends lets the next call try the model at once" */
  it("gives the probe back when the caller's deadline cuts it", async () => {
    let clock = 0;
    const cutByDeadline = (_sent: number, request: PiiDetectionRequest) =>
      new Promise((_answer, reject) => {
        const aborted = new DOMException("Request aborted", "AbortError");
        request.signal.addEventListener("abort", () => reject(aborted), { once: true });
      });
    process = busyProcess({ held: false, now: () => clock, onSend: cutByDeadline });
    process.breakers.open("check");
    clock += MODEL_CALL_RULES.check.coolDownMs;
    const running = process.check(deadline.signal);
    await flush();
    expect(process.sent).toHaveLength(1);
    expect(process.breakers.admit("check")).toBe("refused");

    deadline.abort();
    const outcome = await running;
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "timeout", retried: false });
    expect(process.breakers.admit("check")).toMatchObject({ kind: "probe" });
  });

  /** @scenario "A long check refused by a full slot queue fails as busy" */
  it("fails as busy, calling nothing and blaming nothing on the model, when the queue is full", async () => {
    process = busyProcess({ maxQueued: 0 });

    const outcome = await process.check(deadline.signal);
    await process.free();
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "busy", retried: false, unsent: true });
    expect(process.sent).toEqual([]);
    expect(process.breakers.admit("check")).toEqual({ kind: "call" });
  });
});

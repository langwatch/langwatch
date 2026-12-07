/**
 * @vitest-environment node
 * A long evaluator text's calls over the split slots (ADR-213): a busy process delays the check
 * until the caller's deadline, and an open breaker fails it at once.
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
const CHECK = {
  projectId: "project-1",
  text: TEXT,
  entities: ["email_address"],
  minThreshold: 0.5,
};

/** Lets every pending promise and zero-delay timer run. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** Checks over one split slot another task holds (unless `held` is false) until `free`. */
function busyProcess({
  maxQueued = 100,
  held = true,
  onSend = () => undefined,
}: { maxQueued?: number; held?: boolean; onSend?: (sent: number) => void } = {}) {
  const sent: PiiDetectionRequest[] = [];
  const channel: SplittingPresidioChannel = {
    splits: true,
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => {
      sent.push(request);
      onSend(sent.length);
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
  const breakers = PiiRedactionModelBreakersService.create({ now: () => 0 });
  const model = PresidioRedactionService.create({ presidio: channel, metrics, timeoutMs: 60_000 });
  const attempts = PiiEvaluationAttemptsService.create({
    model,
    splitCalls: PiiRedactionSplitCallsService.create({
      model,
      breakers,
      metrics: { modelPressure: () => undefined },
      slots,
    }),
  });
  const plan = planEvaluationText({ text: TEXT });
  if (plan.kind !== "split") throw new Error("expected a split plan");
  const { calls } = plan;
  const free = async () => {
    release();
    await holder;
  };
  const check = (deadline: AbortSignal) => attempts.split({ input: CHECK, calls, deadline });
  return { check, breakers, calls, sent, free };
}

describe("given a long evaluator text waiting for split slots", () => {
  let process: ReturnType<typeof busyProcess>;
  let deadline: AbortController;

  beforeEach(() => {
    process = busyProcess();
    deadline = new AbortController();
  });

  /** @scenario "A long check waits for a split slot while the process is busy" */
  it("waits while every slot is taken and answers once a slot is freed", async () => {
    const running = process.check(deadline.signal);
    await flush();
    expect(process.sent).toEqual([]);

    await process.free();

    expect((await running).kind).toBe("answered");
    expect(process.sent).toHaveLength(process.calls.length);
  });

  /** @scenario "A long check still waiting at the caller's deadline fails as a timeout" */
  it("fails as a timeout, calling nothing, when the caller's deadline passes while it waits", async () => {
    const running = process.check(deadline.signal);
    await flush();

    deadline.abort();
    const outcome = await running;
    await process.free();
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "timeout", retried: false });
    expect(process.sent).toEqual([]);
    expect(process.breakers.admit("split")).toEqual({ kind: "call" });
  });

  /** @scenario "A long check never waits for an open split breaker" */
  it("fails as breaker_open, calling nothing, when the breaker opened while it waited", async () => {
    const running = process.check(deadline.signal);
    await flush();

    process.breakers.open("split");
    await process.free();

    expect(await running).toEqual({ kind: "failed", reason: "breaker_open", retried: false });
    await flush();
    expect(process.sent).toEqual([]);
  });

  /** @scenario "A long check never waits for an open split breaker" */
  it("stops as breaker_open after its first call when other calls open the breaker", async () => {
    process = busyProcess({
      held: false,
      onSend: (sent) => sent === 1 && process.breakers.open("split"),
    });
    expect(process.calls.length).toBeGreaterThan(1);

    const outcome = await process.check(deadline.signal);
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "breaker_open", retried: false });
    expect(process.sent).toHaveLength(1);
  });

  /** @scenario "A long check refused by a full slot queue fails as busy" */
  it("fails as busy, calling nothing and blaming nothing on the model, when the queue is full", async () => {
    process = busyProcess({ maxQueued: 0 });

    const outcome = await process.check(deadline.signal);
    await process.free();
    await flush();

    expect(outcome).toEqual({ kind: "failed", reason: "busy", retried: false });
    expect(process.sent).toEqual([]);
    expect(process.breakers.admit("split")).toEqual({ kind: "call" });
  });
});

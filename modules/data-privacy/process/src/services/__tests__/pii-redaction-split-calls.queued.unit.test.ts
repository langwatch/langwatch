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
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { PresidioRedactionService } from "../presidio-redaction.service.ts";
import { metrics } from "./pii-redaction-model.split-setup.fixture.ts";
import { filler } from "./pii-redaction-split.fixture.ts";

const TEXT = filler(12_000);

/** Lets every pending promise and zero-delay timer run. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** Split calls over one slot another task holds until `free`, on a model finding nothing. */
function busyProcess({ maxQueued = 100 }: { maxQueued?: number } = {}) {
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
  const holder = slots.run({ task: () => new Promise<void>((done) => (release = done)) });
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

  const check = () =>
    process.splitCalls.runQueued({
      input: { texts: [TEXT], piiRedactionLevel: "STRICT" },
      calls: process.calls,
      deadline: deadline.signal,
      onUnavailable: () => (unavailable += 1),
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

    expect(outcome).toMatchObject({ kind: "failed", reason: "busy" });
    expect(process.sent).toEqual([]);
    expect(unavailable).toBe(0);
  });
});

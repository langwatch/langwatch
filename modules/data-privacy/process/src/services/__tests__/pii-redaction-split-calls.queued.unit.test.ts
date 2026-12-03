/**
 * @vitest-environment node
 * An evaluator text's split calls waiting for split slots (ADR-211): a busy process delays the
 * check until the caller's deadline instead of failing it.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */

import { ConcurrencyLimiter } from "@langwatch/limiter";
import { beforeEach, describe, expect, it } from "vitest";

import type {
  PiiModelChannel,
  PiiRedactionModelOutcome,
  PiiRedactionModelRequest,
} from "../../channels/pii-model.channel.ts";
import { planEvaluationText } from "../../rules/pii-redaction-split.rules.ts";
import { PiiModelExchangeService } from "../pii-model-exchange.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { metrics } from "./pii-redaction-model.split-setup.fixture.ts";
import { filler } from "./pii-redaction-split.fixture.ts";

const TEXT = filler(12_000);

/** Lets every pending promise and zero-delay timer run. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** Split calls over one slot another task holds until `free`, on a model finding nothing. */
function busyProcess() {
  const sent: PiiRedactionModelRequest[] = [];
  const channel: PiiModelChannel = {
    detect: async (request: PiiRedactionModelRequest): Promise<PiiRedactionModelOutcome> => {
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
  const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 });
  let release: () => void = () => undefined;
  const holder = slots.run({ task: () => new Promise<void>((done) => (release = done)) });
  const splitCalls = PiiRedactionSplitCallsService.create({
    model: PiiModelExchangeService.create({ channel, metrics, timeoutMs: 60_000 }),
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
      input: { texts: [TEXT] },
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
});

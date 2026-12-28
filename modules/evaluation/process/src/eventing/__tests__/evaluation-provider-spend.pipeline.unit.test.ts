/**
 * Langevals usage the ledger did not take goes through the real hand-off to the pipeline on a
 * memory eventing runtime, and is recorded once or left dead; never dropped.
 * Spec: modules/evaluation/specs/evaluation-provider-spend.feature
 */
import { PROVIDER_USAGE_RETRY_MAX_ATTEMPTS } from "@langwatch/gateway-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  type Answer,
  evaluationCalls,
  MODEL,
  PROJECT_ID,
  REQUEST_ID,
} from "./fixtures/evaluation-provider-spend.fixtures.ts";

const NOT_WRITTEN = "langevals provider usage not written to the ledger";
const FIGURES = {
  requestId: REQUEST_ID,
  projectId: PROJECT_ID,
  model: MODEL,
  requestType: "evaluation",
  usage: expect.objectContaining({ input_tokens: 900, output_tokens: 40 }),
};

const open: ReturnType<typeof evaluationCalls>[] = [];

function lane(input: Parameters<typeof evaluationCalls>[0]) {
  const opened = evaluationCalls(input);
  open.push(opened);
  return opened;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.stop()));
});

describe("given an evaluation whose first ledger write of its langevals usage fails", () => {
  /** @scenario "A langevals usage write that fails once is retried and recorded exactly once" */
  it("returns the verdict unchanged and hands the usage to the worker by its request id", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });

    expect(await spend.evaluate()).toMatchObject({ status: "processed", score: 1 });

    const handed = await spend.firstAttempt();
    expect(handed).toMatchObject({ status: "dispatched", payload: { entry: FIGURES } });
  });

  /** @scenario "A langevals usage write that fails once is retried and recorded exactly once" */
  it("writes it to the ledger on the worker's retry, once however often the hand-off arrives", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });
    await spend.evaluate();
    await spend.firstAttempt();

    await spend.handOffAgain();
    await spend.handOffAgain();
    await spend.stop();

    expect(spend.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a ledger that refuses the usage for good", () => {
  /** @scenario "Langevals usage the ledger refuses for good is logged once, not retried" */
  it("hands nothing to the worker and logs the usage once with every figure", async () => {
    for (const status of ["unattributed", "unavailable"] as const) {
      const spend = lane({ ledgerAnswers: [status] });

      expect(await spend.evaluate()).toMatchObject({ status: "processed" });

      expect(await spend.messages()).toEqual([]);
      const logged = spend.lines.filter((line) => line.msg === NOT_WRITTEN);
      expect(logged).toEqual([expect.objectContaining({ ...FIGURES, status })]);
    }
  });

  /** @scenario "Langevals usage the ledger refuses for good is logged once, not retried" */
  it("ends a handed-off write the gateway cannot attribute without retrying it", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "unattributed"] });
    await spend.evaluate();

    expect(await spend.firstAttempt()).toMatchObject({ status: "dispatched", attempts: 1 });
    expect(spend.ledger.recorded).toHaveLength(2);
    expect(spend.lines.findLine("error", NOT_WRITTEN)).toMatchObject({
      ...FIGURES,
      status: "unattributed",
    });
  });
});

describe("given an evaluation whose every ledger write of its langevals usage fails", () => {
  /** @scenario "A langevals usage write that keeps failing ends dead in the outbox, not dropped" */
  it("ends dead in the outbox with every figure, then is written once redriven", async () => {
    const spend = lane({
      ledgerAnswers: [
        ...Array<Answer>(1 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS).fill("throw"),
        "recorded",
      ],
    });
    await spend.evaluate();
    expect(await spend.firstAttempt()).toMatchObject({ status: "pending", attempts: 1 });
    await spend.stop();

    await spend.drain({ passes: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS + 2 });

    const [dead, ...rest] = await spend.messages();
    expect(rest).toEqual([]);
    expect(dead).toMatchObject({
      status: "dead",
      attempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
      payload: { entry: FIGURES },
    });

    expect(await spend.redrive()).toBe(1);
    await spend.drain();
    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
    expect(spend.ledger.recorded).toHaveLength(2 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS);
  });
});

describe("given a ledger write that fails and a hand-off that cannot take it", () => {
  /** @scenario "Langevals usage the hand-off cannot take either is logged with every figure" */
  it("returns the verdict and logs the usage when the hand-off is not connected", async () => {
    const spend = lane({ ledgerAnswers: ["throw"], connected: false });

    expect(await spend.evaluate()).toMatchObject({ status: "processed" });

    expect(spend.lines.findLine("error", NOT_WRITTEN)).toMatchObject({
      ...FIGURES,
      error: expect.anything(),
      reason: expect.anything(),
    });
    expect(await spend.messages()).toEqual([]);
  });

  /** @scenario "Langevals usage the hand-off cannot take either is logged with every figure" */
  it("answers within the bound, logs the usage, and the late send still lands once", async () => {
    let settle = () => {};
    const sendsAfter = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const spend = lane({ ledgerAnswers: ["throw", "recorded"], sendsAfter, handOffTimeoutMs: 20 });

    expect(await spend.evaluate()).toMatchObject({ status: "processed" });
    expect(spend.lines.findLine("error", NOT_WRITTEN)).toMatchObject({
      ...FIGURES,
      reason: expect.anything(),
    });
    expect(await spend.messages()).toEqual([]);

    settle();

    expect(await spend.firstAttempt()).toMatchObject({
      status: "dispatched",
      payload: { entry: FIGURES },
    });
    expect(spend.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
  });
});

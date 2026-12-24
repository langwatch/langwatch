/**
 * A platform call's usage the ledger did not take goes through the real hand-off to the pipeline
 * on a memory eventing runtime, and is recorded once or left dead; never dropped.
 * Spec: modules/model-provider/specs/model-provider-platform-spend.feature
 */
import {
  PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
  providerUsageRetryDelayMs,
} from "@langwatch/gateway-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  type Answer,
  ANSWER,
  MODEL,
  PROJECT_ID,
  REQUEST_ID,
  platformCalls,
} from "./fixtures/model-provider-platform-spend.fixtures.ts";

const NOT_WRITTEN = "platform call usage not written to the ledger";
const FIGURES = {
  requestId: REQUEST_ID,
  projectId: PROJECT_ID,
  model: MODEL,
  requestType: "platform",
  usage: expect.objectContaining({ input_tokens: 1_000, output_tokens: 80 }),
};

const open: ReturnType<typeof platformCalls>[] = [];

function lane(input: Parameters<typeof platformCalls>[0]) {
  const opened = platformCalls(input);
  open.push(opened);
  return opened;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.stop()));
});

describe("given a platform call whose first ledger write fails", () => {
  /** @scenario "A platform call's ledger write that fails once is retried and recorded exactly once" */
  it("returns the generated answer unchanged and hands the usage to the worker by its request id", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });

    expect(await spend.generate()).toBe(ANSWER);

    const handed = await spend.firstAttempt();
    expect(handed).toMatchObject({ status: "dispatched", payload: { entry: FIGURES } });
  });

  /** @scenario "A platform call's ledger write that fails once is retried and recorded exactly once" */
  it("hands a streamed call's usage to the worker once the stream finishes", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });

    expect(await spend.stream()).toBe(ANSWER);

    expect(await spend.firstAttempt()).toMatchObject({ payload: { entry: FIGURES } });
  });

  /** @scenario "A platform call's ledger write that fails once is retried and recorded exactly once" */
  it("writes it to the ledger on the worker's retry, once however often the hand-off arrives", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });
    await spend.generate();
    await spend.firstAttempt();

    await spend.handOffAgain();
    await spend.handOffAgain();
    await spend.stop();

    expect(spend.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
    expect(spend.ledger.recorded[1]).toMatchObject(spend.ledger.recorded[0] ?? {});
    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a project the gateway cannot attribute to a team", () => {
  /** @scenario "Platform call usage for a project with no team to bill is logged once, not retried" */
  it("hands nothing to the worker and logs the usage once with every figure", async () => {
    const spend = lane({ ledgerAnswers: ["unattributed"] });

    expect(await spend.generate()).toBe(ANSWER);

    expect(await spend.messages()).toEqual([]);
    expect(spend.ledger.recorded).toHaveLength(1);
    const logged = spend.lines.filter((line) => line.msg === NOT_WRITTEN);
    expect(logged).toEqual([expect.objectContaining({ ...FIGURES, status: "unattributed" })]);
  });

  /** @scenario "Platform call usage for a project with no team to bill is logged once, not retried" */
  it("ends a handed-off write the gateway cannot attribute without retrying it", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "unattributed"] });
    await spend.generate();

    const handed = await spend.firstAttempt();

    expect(handed).toMatchObject({ status: "dispatched", attempts: 1 });
    expect(spend.ledger.recorded).toHaveLength(2);
    expect(spend.lines.findLine("error", NOT_WRITTEN)).toMatchObject({
      ...FIGURES,
      status: "unattributed",
    });
  });
});

describe("given a platform call whose every ledger write fails", () => {
  /** @scenario "A platform call's ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("keeps retrying for over six hours before it gives up", () => {
    const delays = Array.from({ length: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS - 1 }, (_, index) =>
      providerUsageRetryDelayMs({ attempt: index + 1 }),
    );
    const spanSeconds = delays.reduce((sum, delay) => sum + delay, 0) / 1000;

    expect(PROVIDER_USAGE_RETRY_MAX_ATTEMPTS).toBe(21);
    expect(Math.max(...delays)).toBe(30 * 60 * 1000);
    expect(spanSeconds).toBe(6 * 3600 + 12 * 60 + 35);
  });

  /** @scenario "A platform call's ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("ends dead in the outbox with every figure once the retries run out", async () => {
    const spend = lane({ ledgerAnswers: ["throw"] });
    await spend.generate();
    expect(await spend.firstAttempt()).toMatchObject({ status: "pending", attempts: 1 });
    await spend.stop();

    await spend.drain({ passes: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS + 2 });

    const [message, ...rest] = await spend.messages();
    expect(rest).toEqual([]);
    expect(message).toMatchObject({
      status: "dead",
      attempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
      payload: { entry: FIGURES },
    });
    expect(spend.ledger.recorded).toHaveLength(1 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS);
  });

  /** @scenario "A platform call's ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("is written once an operator redrives it after the ledger is back", async () => {
    const spend = lane({
      ledgerAnswers: [
        ...Array<Answer>(1 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS).fill("throw"),
        "recorded",
      ],
    });
    await spend.generate();
    await spend.firstAttempt();
    await spend.stop();
    await spend.drain({ passes: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS + 2 });

    expect(await spend.redrive()).toBe(1);
    await spend.drain();

    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
    expect(spend.ledger.recorded).toHaveLength(2 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS);
  });
});

describe("given a deployment whose gateway has no spend pipeline", () => {
  /** @scenario "A deployment with no spend ledger hands no platform call usage to the worker" */
  it("hands nothing to the worker", async () => {
    const spend = lane({ ledgerAnswers: ["unavailable"] });

    expect(await spend.generate()).toBe(ANSWER);

    expect(await spend.messages()).toEqual([]);
    expect(spend.lines.findLine("error", NOT_WRITTEN)).toMatchObject({ status: "unavailable" });
  });
});

describe("given a ledger write that fails and a hand-off that is not connected", () => {
  /** @scenario "Platform call usage the hand-off cannot take either is logged with every figure" */
  it("returns the answer and logs the usage as not written, with every figure", async () => {
    const spend = lane({ ledgerAnswers: ["throw"], connected: false });

    expect(await spend.generate()).toBe(ANSWER);

    expect(spend.lines.findLine("error", NOT_WRITTEN)).toMatchObject({
      ...FIGURES,
      error: expect.anything(),
      reason: expect.anything(),
    });
    expect(await spend.messages()).toEqual([]);
  });
});

describe("given a ledger write that fails and a hand-off that does not answer within its bound", () => {
  /** @scenario "Platform call usage the hand-off cannot take either is logged with every figure" */
  it("answers without waiting, logs the usage, and the late send still lands once", async () => {
    let settle = () => {};
    const sendsAfter = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const spend = lane({ ledgerAnswers: ["throw", "recorded"], sendsAfter, handOffTimeoutMs: 20 });

    expect(await spend.generate()).toBe(ANSWER);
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
    expect(await spend.messages()).toHaveLength(1);
    expect(spend.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
  });
});

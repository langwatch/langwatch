/**
 * A workflow node's usage the ledger did not take goes through the real hand-off to the pipeline
 * on a memory eventing runtime, and is recorded once or left dead; never dropped.
 * Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS,
  workflowProviderSpendRetryDelayMs,
} from "../workflow-provider-spend.process.ts";
import {
  type Answer,
  answer,
  PROJECT_ID,
  REQUEST_ID,
  worker,
} from "./fixtures/workflow-provider-spend.fixtures.ts";

const open: ReturnType<typeof worker>[] = [];

function lane(input: Parameters<typeof worker>[0]) {
  const opened = worker(input);
  open.push(opened);
  return opened;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.stop()));
});

describe("given a workflow node's usage whose first ledger write fails", () => {
  /** @scenario "A ledger write that fails once is retried and recorded exactly once" */
  it("returns the run's answer unchanged and hands the usage to the worker by its request id", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });

    expect(await spend.run()).toEqual(answer);

    const handed = await spend.firstAttempt();
    expect(handed).toMatchObject({
      payload: { entry: { requestId: REQUEST_ID, projectId: PROJECT_ID } },
    });
  });

  /** @scenario "A ledger write that fails once is retried and recorded exactly once" */
  it("writes it to the ledger on the worker's retry, once however often the hand-off arrives", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });
    await spend.run();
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
  /** @scenario "Usage for a project with no team to bill is logged once, not retried" */
  it("hands nothing to the worker and logs the usage once with every figure", async () => {
    const spend = lane({ ledgerAnswers: ["unattributed"] });

    expect(await spend.run()).toEqual(answer);

    expect(spend.handedOff).toEqual([]);
    expect(await spend.messages()).toEqual([]);
    expect(spend.ledger.recorded).toHaveLength(1);
    const logged = spend.lines.filter(
      (line) => line.msg === "workflow provider usage not written to the ledger",
    );
    expect(logged).toEqual([
      expect.objectContaining({
        requestId: REQUEST_ID,
        projectId: PROJECT_ID,
        status: "unattributed",
        usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
      }),
    ]);
  });

  /** @scenario "Usage for a project with no team to bill is logged once, not retried" */
  it("ends a handed-off write the gateway cannot attribute without retrying it", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "unattributed"] });
    await spend.run();

    const handed = await spend.firstAttempt();

    expect(handed).toMatchObject({ status: "dispatched", attempts: 1 });
    expect(spend.ledger.recorded).toHaveLength(2);
  });
});

describe("given a workflow node's usage whose every ledger write fails", () => {
  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("keeps retrying for over six hours before it gives up", () => {
    const delays = Array.from({ length: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS - 1 }, (_, index) =>
      workflowProviderSpendRetryDelayMs({ attempt: index + 1 }),
    );
    const spanSeconds = delays.reduce((sum, delay) => sum + delay, 0) / 1000;

    expect(WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS).toBe(21);
    expect(Math.max(...delays)).toBe(30 * 60 * 1000);
    expect(spanSeconds).toBe(6 * 3600 + 12 * 60 + 35);
  });

  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("ends dead in the outbox with every figure once the retries run out", async () => {
    const spend = lane({ ledgerAnswers: ["throw"] });
    await spend.run();
    expect(await spend.firstAttempt()).toMatchObject({ status: "pending", attempts: 1 });
    await spend.stop();

    await spend.drain({ passes: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS + 2 });

    const [message, ...rest] = await spend.messages();
    expect(rest).toEqual([]);
    expect(message).toMatchObject({
      status: "dead",
      attempts: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS,
      payload: {
        entry: {
          requestId: REQUEST_ID,
          projectId: PROJECT_ID,
          model: "openai/gpt-5-mini",
          usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
        },
      },
    });
    expect(spend.ledger.recorded).toHaveLength(1 + WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS);
  });

  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("is written once an operator redrives it after the ledger is back", async () => {
    const spend = lane({
      ledgerAnswers: [
        ...Array<Answer>(1 + WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS).fill("throw"),
        "recorded",
      ],
    });
    await spend.run();
    await spend.firstAttempt();
    await spend.stop();
    await spend.drain({ passes: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS + 2 });

    expect(await spend.redrive()).toBe(1);
    await spend.drain();

    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a deployment whose gateway has no spend pipeline", () => {
  /** @scenario "A deployment with no spend ledger hands nothing to the worker" */
  it("hands nothing to the worker", async () => {
    const spend = lane({ ledgerAnswers: ["unavailable"] });

    await spend.run();

    expect(spend.handedOff).toEqual([]);
    expect(await spend.messages()).toEqual([]);
  });
});

describe("given a ledger write that fails and a hand-off that is not connected", () => {
  /** @scenario "Usage the hand-off cannot take either is logged with every figure" */
  it("returns the run's answer and logs the usage as not written, with every figure", async () => {
    const spend = lane({ ledgerAnswers: ["throw"], connected: false });

    expect(await spend.run()).toEqual(answer);

    expect(
      spend.lines.findLine("error", "workflow provider usage not written to the ledger"),
    ).toMatchObject({
      requestId: REQUEST_ID,
      projectId: PROJECT_ID,
      model: "openai/gpt-5-mini",
      usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
      reason: expect.anything(),
    });
    expect(await spend.messages()).toEqual([]);
  });
});

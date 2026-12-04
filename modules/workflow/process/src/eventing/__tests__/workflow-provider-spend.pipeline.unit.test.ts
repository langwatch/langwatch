/**
 * A workflow node's usage the ledger did not take is handed to the worker, retried through the
 * outbox over one memory process store, and recorded once or left dead; never dropped.
 * Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import { describe, expect, it } from "vitest";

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

describe("given a workflow node's usage whose first ledger write fails", () => {
  /** @scenario "A ledger write that fails once is retried and recorded exactly once" */
  it("returns the run's answer unchanged and hands the usage to the worker by its request id", async () => {
    const lane = worker({ ledgerAnswers: ["throw", "recorded"] });

    expect(await lane.run()).toEqual(answer);

    expect(lane.handedOff).toEqual([
      { entry: expect.objectContaining({ requestId: REQUEST_ID, projectId: PROJECT_ID }) },
    ]);
  });

  /** @scenario "A ledger write that fails once is retried and recorded exactly once" */
  it("writes it to the ledger on the worker's retry, once however often the hand-off arrives", async () => {
    const lane = worker({ ledgerAnswers: ["throw", "recorded"] });
    await lane.run();

    await lane.deliverHandOffs();
    await lane.deliverHandOffs();
    await lane.drain();

    expect(lane.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
    expect(lane.ledger.recorded[1]).toMatchObject(lane.ledger.recorded[0] ?? {});
    const messages = await lane.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a project the gateway cannot attribute to a team", () => {
  /** @scenario "Usage for a project with no team to bill is logged once, not retried" */
  it("hands nothing to the worker and logs the usage once with every figure", async () => {
    const lane = worker({ ledgerAnswers: ["unattributed"] });

    expect(await lane.run()).toEqual(answer);

    expect(lane.handedOff).toEqual([]);
    expect(lane.ledger.recorded).toHaveLength(1);
    const logged = lane.lines.filter(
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
    const lane = worker({ ledgerAnswers: ["throw", "unattributed"] });
    await lane.run();
    await lane.deliverHandOffs();

    await lane.drain();

    const messages = await lane.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
    expect(lane.ledger.recorded).toHaveLength(2);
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
    const lane = worker({ ledgerAnswers: ["throw"] });
    await lane.run();
    await lane.deliverHandOffs();

    await lane.drain({ passes: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS + 2 });

    const [message, ...rest] = await lane.messages();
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
    expect(lane.ledger.recorded).toHaveLength(1 + WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS);
  });

  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("is written once an operator redrives it after the ledger is back", async () => {
    const lane = worker({
      ledgerAnswers: [
        ...Array<Answer>(1 + WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS).fill("throw"),
        "recorded",
      ],
    });
    await lane.run();
    await lane.deliverHandOffs();
    await lane.drain({ passes: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS + 2 });

    expect(await lane.redrive()).toBe(1);
    await lane.drain();

    const messages = await lane.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a deployment whose gateway has no spend pipeline", () => {
  /** @scenario "A deployment with no spend ledger hands nothing to the worker" */
  it("hands nothing to the worker", async () => {
    const lane = worker({ ledgerAnswers: ["unavailable"] });

    await lane.run();

    expect(lane.handedOff).toEqual([]);
  });
});

describe("given a ledger write that fails and a hand-off that fails too", () => {
  /** @scenario "Usage the hand-off cannot take either is logged with every figure" */
  it("returns the run's answer and logs the usage as not written, with every figure", async () => {
    const lane = worker({ ledgerAnswers: ["throw"], handOffFails: true });

    expect(await lane.run()).toEqual(answer);

    expect(
      lane.lines.findLine("error", "workflow provider usage not written to the ledger"),
    ).toMatchObject({
      requestId: REQUEST_ID,
      projectId: PROJECT_ID,
      model: "openai/gpt-5-mini",
      usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
    });
  });
});

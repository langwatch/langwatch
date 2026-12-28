/**
 * Provider usage an earlier release handed over is recorded once or left dead; never dropped.
 * Spec: modules/evaluation/specs/evaluation-provider-spend.feature
 */
import { PROVIDER_USAGE_RETRY_MAX_ATTEMPTS } from "@langwatch/gateway-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  type Answer,
  handedOffUsage,
  MODEL,
  PROJECT_ID,
  REQUEST_ID,
} from "./fixtures/evaluation-provider-spend.fixtures.ts";

const NOT_WRITTEN = "handed-off provider usage not written to the ledger";
const FIGURES = {
  requestId: REQUEST_ID,
  projectId: PROJECT_ID,
  model: MODEL,
  requestType: "evaluation",
  usage: expect.objectContaining({ input_tokens: 900, output_tokens: 40 }),
};

const open: ReturnType<typeof handedOffUsage>[] = [];

function lane(input: Parameters<typeof handedOffUsage>[0]) {
  const opened = handedOffUsage(input);
  open.push(opened);
  return opened;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.stop()));
});

describe("given usage handed over by an earlier release", () => {
  /** @scenario "Handed-off usage whose write fails once is retried and recorded exactly once" */
  it("writes it on the retry, once however often it was handed over", async () => {
    const spend = lane({ ledgerAnswers: ["throw", "recorded"] });
    await spend.handOver();
    expect(await spend.firstAttempt()).toMatchObject({ status: "pending", attempts: 1 });

    await spend.handOver();
    await spend.stop();
    await spend.drain();

    expect(spend.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
    const messages = await spend.messages();
    expect(messages).toMatchObject([{ status: "dispatched", payload: { entry: FIGURES } }]);
  });

  /** @scenario "Handed-off usage the ledger refuses for good is logged once, not retried" */
  it.each(["unattributed", "unavailable"] as const)(
    "ends a write the ledger answers %s without retrying it, and logs every figure",
    async (status) => {
      const spend = lane({ ledgerAnswers: [status] });
      await spend.handOver();

      expect(await spend.firstAttempt()).toMatchObject({ status: "dispatched", attempts: 1 });

      expect(spend.ledger.recorded).toHaveLength(1);
      const logged = spend.lines.filter((line) => line.msg === NOT_WRITTEN);
      expect(logged).toEqual([expect.objectContaining({ ...FIGURES, status })]);
    },
  );

  /** @scenario "Handed-off usage whose write keeps failing ends dead in the outbox, not dropped" */
  it("ends dead in the outbox with every figure, then is written once redriven", async () => {
    const spend = lane({
      ledgerAnswers: [
        ...Array<Answer>(PROVIDER_USAGE_RETRY_MAX_ATTEMPTS).fill("throw"),
        "recorded",
      ],
    });
    await spend.handOver();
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
    expect(spend.ledger.recorded).toHaveLength(1 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS);
  });
});

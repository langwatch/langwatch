import { InMemoryProcessStore, type JsonValue, OutboxDispatcherService } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

/**
 * @vitest-environment node
 * The outbox of the judge's priced facts clears what it recorded and keeps what it could not.
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { instantEvalJudgeSpendPricedOf } from "../../rules/instant-eval-judge-spend.rules.ts";
import { OutboxInstantEvalJudgeSpend } from "../instant-eval-judge-spend.intent.ts";
import {
  INSTANT_EVAL_JUDGE_SPEND_INITIAL_STATE,
  INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
  INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT,
  INSTANT_EVAL_JUDGE_SPEND_RETENTION_MS,
  instantEvalJudgeSpendPruneWake,
  RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT,
} from "../instant-eval-judge-spend.process.ts";

const AT = 1_760_000_000_000;
const ORGANIZATION_ID = "organization-1";

const fact = (requestId: string) =>
  instantEvalJudgeSpendPricedOf({
    organizationId: ORGANIZATION_ID,
    projectId: "project-1",
    requestId,
    inputTokens: 500,
    occurredAt: AT,
  }).fact;

/** Two kept facts, one the worker recorded and one it gave up on, and the time it did so. */
async function outboxWithOneRecordedAndOneDead() {
  const store = InMemoryProcessStore.createForTesting();
  const outbox = OutboxInstantEvalJudgeSpend.create(store);
  await outbox.keep({ fact: fact("recorded") });
  await outbox.keep({ fact: fact("refused") });
  const settledAt = nowInstant().epochMilliseconds + 1_000;
  await new OutboxDispatcherService({
    store,
    handlers: {
      [RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT]: async ({ message }) => {
        if (message.messageKey === "refused") throw new Error("Connection is closed.");
      },
    },
    maxAttempts: 1,
    processNames: [INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME],
  }).runOnce({ now: settledAt, limit: 10 });

  const statusOf = async (requestId: string) =>
    (
      await store.findMessagesByRef({
        ref: {
          processName: INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
          projectId: ORGANIZATION_ID,
          processKey: requestId,
        },
      })
    ).map(({ status }) => status);
  return { outbox, settledAt, statusOf };
}

describe("the outbox of the judge's priced facts", () => {
  describe("when the daily wake fires", () => {
    it("asks for one prune, keyed by its scheduled time", () => {
      const prune = vi.fn((messageKey: string, payload: JsonValue) => ({
        messageKey,
        intentType: INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT,
        payload,
      }));

      const evolution = instantEvalJudgeSpendPruneWake(INSTANT_EVAL_JUDGE_SPEND_INITIAL_STATE, {
        at: AT,
        now: AT,
        key: INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
        projectId: "__global__",
        intent: intentAccessorOf({ [INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT]: prune }),
      });

      expect(prune).toHaveBeenCalledWith(`prune:${AT}`, { scheduledFor: AT });
      expect(evolution.intents).toHaveLength(1);
      expect(evolution.state).toEqual({ lastPruneAt: AT });
    });
  });

  describe("given one kept fact was recorded and one ended dead", () => {
    /** @scenario "The daily prune clears the judge's recorded facts from the outbox and keeps the failed ones" */
    it("deletes the recorded one after two days and keeps the dead one", async () => {
      const { outbox, settledAt, statusOf } = await outboxWithOneRecordedAndOneDead();
      expect(await statusOf("recorded")).toEqual(["dispatched"]);

      await outbox.pruneRecorded({ now: settledAt + INSTANT_EVAL_JUDGE_SPEND_RETENTION_MS + 1 });

      expect(await statusOf("recorded")).toEqual([]);
      expect(await statusOf("refused")).toEqual(["dead"]);
    });

    it("keeps a recorded one younger than two days", async () => {
      const { outbox, settledAt, statusOf } = await outboxWithOneRecordedAndOneDead();

      await outbox.pruneRecorded({ now: settledAt + INSTANT_EVAL_JUDGE_SPEND_RETENTION_MS - 1 });

      expect(await statusOf("recorded")).toEqual(["dispatched"]);
    });
  });
});

/**
 * @vitest-environment node
 * The outbox of priced PII facts clears what it recorded and keeps what it could not.
 * Spec: modules/data-privacy/specs/pii-redaction-billing.feature
 */
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { InMemoryProcessStore, type JsonValue, OutboxDispatcherService } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { OutboxPiiRedactionSpend } from "../pii-redaction-spend.intent.ts";
import {
  PII_REDACTION_SPEND_INITIAL_STATE,
  PII_REDACTION_SPEND_PROCESS_NAME,
  PII_REDACTION_SPEND_PRUNE_INTENT,
  PII_REDACTION_SPEND_RETENTION_MS,
  piiRedactionSpendPruneWake,
  RECORD_PII_REDACTION_SPEND_INTENT,
} from "../pii-redaction-spend.process.ts";

const AT = 1_760_000_000_000;
const ORGANIZATION_ID = "organization-1";

const fact = (requestId: string): PiiRedactionSpendPricedEventData => ({
  tenantId: ORGANIZATION_ID,
  occurredAt: AT,
  organizationId: ORGANIZATION_ID,
  projectId: "project-1",
  requestId,
  model: "pii-redaction-model",
  rateVersion: "pii_redaction@500nano_per_char",
  characters: 1_000,
  texts: 2,
  priceNanoUsd: 500_000,
  costNanoUsd: 93_534,
});

/** Two kept facts, one the worker recorded and one it gave up on, and the time it did so. */
async function outboxWithOneRecordedAndOneDead() {
  const store = InMemoryProcessStore.createForTesting();
  const outbox = OutboxPiiRedactionSpend.create(store);
  await outbox.keep({ fact: fact("recorded") });
  await outbox.keep({ fact: fact("refused") });
  const settledAt = nowInstant().epochMilliseconds + 1_000;
  await new OutboxDispatcherService({
    store,
    handlers: {
      [RECORD_PII_REDACTION_SPEND_INTENT]: async ({ message }) => {
        if (message.messageKey === "refused") throw new Error("Connection is closed.");
      },
    },
    maxAttempts: 1,
    processNames: [PII_REDACTION_SPEND_PROCESS_NAME],
  }).runOnce({ now: settledAt, limit: 10 });

  const statusOf = async (requestId: string) =>
    (
      await store.findMessagesByRef({
        ref: {
          processName: PII_REDACTION_SPEND_PROCESS_NAME,
          projectId: ORGANIZATION_ID,
          processKey: requestId,
        },
      })
    ).map(({ status }) => status);
  return { outbox, settledAt, statusOf };
}

describe("the outbox of priced PII facts", () => {
  describe("when the daily wake fires", () => {
    it("asks for one prune, keyed by its scheduled time", () => {
      const prune = vi.fn((messageKey: string, payload: JsonValue) => ({
        messageKey,
        intentType: PII_REDACTION_SPEND_PRUNE_INTENT,
        payload,
      }));

      const evolution = piiRedactionSpendPruneWake(PII_REDACTION_SPEND_INITIAL_STATE, {
        at: AT,
        now: AT,
        key: PII_REDACTION_SPEND_PROCESS_NAME,
        projectId: "__global__",
        intent: intentAccessorOf({ [PII_REDACTION_SPEND_PRUNE_INTENT]: prune }),
      });

      expect(prune).toHaveBeenCalledWith(`prune:${AT}`, { scheduledFor: AT });
      expect(evolution.intents).toHaveLength(1);
      expect(evolution.state).toEqual({ lastPruneAt: AT });
    });
  });

  describe("given one kept fact was recorded and one ended dead", () => {
    /** @scenario "The daily prune clears recorded facts from the outbox and keeps the failed ones" */
    it("deletes the recorded one after two days and keeps the dead one", async () => {
      const { outbox, settledAt, statusOf } = await outboxWithOneRecordedAndOneDead();
      expect(await statusOf("recorded")).toEqual(["dispatched"]);

      await outbox.pruneRecorded({ now: settledAt + PII_REDACTION_SPEND_RETENTION_MS + 1 });

      expect(await statusOf("recorded")).toEqual([]);
      expect(await statusOf("refused")).toEqual(["dead"]);
    });

    it("keeps a recorded one younger than two days", async () => {
      const { outbox, settledAt, statusOf } = await outboxWithOneRecordedAndOneDead();

      await outbox.pruneRecorded({ now: settledAt + PII_REDACTION_SPEND_RETENTION_MS - 1 });

      expect(await statusOf("recorded")).toEqual(["dispatched"]);
    });
  });
});

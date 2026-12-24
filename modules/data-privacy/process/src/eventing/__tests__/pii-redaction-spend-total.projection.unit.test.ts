/**
 * @vitest-environment node
 * data-privacy's own total of each organisation's priced PII spend, folded on the spend pipeline.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import {
  PII_REDACTION_SPEND_MODEL,
  PII_REDACTION_RATE_VERSION,
  type PiiRedactionSpendPricedEventData,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryPiiRedactionSpendTotalRepository } from "../../repositories/memory/memory.pii-redaction-spend-total.repository.ts";
import type { PiiRedactionSpendService } from "../../services/pii-redaction-spend.service.ts";
import { buildPiiRedactionSpendPipeline } from "../pii-redaction-spend.pipeline.ts";

const ORGANIZATION = "organization-1";
const CENT = 10_000_000;

function callOf({
  requestId,
  priceNanoUsd,
}: {
  requestId: string;
  priceNanoUsd: number;
}): PiiRedactionSpendPricedEventData {
  return {
    tenantId: ORGANIZATION,
    occurredAt: Date.UTC(2026, 11, 1),
    organizationId: ORGANIZATION,
    projectId: "project-1",
    requestId,
    model: PII_REDACTION_SPEND_MODEL,
    rateVersion: PII_REDACTION_RATE_VERSION,
    characters: 1_000,
    texts: 1,
    priceNanoUsd,
    costNanoUsd: 1,
  };
}

function spendOnEventing() {
  const totals = MemoryPiiRedactionSpendTotalRepository.create();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const spend = eventing.register(
    buildPiiRedactionSpendPipeline({
      spendTotals: totals,
      spend: createApiFixture<Pick<PiiRedactionSpendService, "recordKept">>(),
      pruneRecorded: async () => void 0,
    }),
  );
  const record = (call: PiiRedactionSpendPricedEventData) =>
    spend.commands.recordSpendPriced.send(call);
  const total = async () => (await totals.findTotal({ organizationId: ORGANIZATION })).spentNanoUsd;
  return { record, total };
}

describe("given an organisation's spend total", () => {
  describe("when two priced calls are recorded and the second is recorded again", () => {
    /** @scenario "The spend total adds every priced call and counts a repeated call once" */
    it("sums the two calls once each", async () => {
      const spend = spendOnEventing();

      await spend.record(callOf({ requestId: "call-1", priceNanoUsd: 20 * CENT }));
      await spend.record(callOf({ requestId: "call-2", priceNanoUsd: 30 * CENT }));
      await spend.record(callOf({ requestId: "call-2", priceNanoUsd: 30 * CENT }));

      expect(await spend.total()).toBe(50 * CENT);
    });
  });

  describe("when an unpriced call of a free-listed organisation is recorded", () => {
    /** @scenario "An unpriced call adds nothing to the spend total" */
    it("stays at zero", async () => {
      const spend = spendOnEventing();

      await spend.record(callOf({ requestId: "free-call", priceNanoUsd: 0 }));

      expect(await spend.total()).toBe(0);
    });
  });

  describe("when no call was ever recorded", () => {
    it("reads zero", async () => {
      expect(await spendOnEventing().total()).toBe(0);
    });
  });
});

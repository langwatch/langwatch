// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The memory twin of billing's summed spend read answers as the ClickHouse read does.
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryBillingGatewaySpendRepository } from "../memory.billing-gateway-spend.repository.ts";
import { MemoryBillingStore } from "../memory.billing.store.ts";

const spend = (row: {
  requestId: string;
  tenantId?: string;
  requestType?: string;
  status?: string;
  costNanoUsd?: number;
  occurredAtMs: number;
}) => ({
  tenantId: "project-a",
  requestType: "pii_redaction",
  status: "confirmed",
  costNanoUsd: 10,
  ...row,
});

describe("MemoryBillingGatewaySpendRepository.findSpendSumsByRequestType", () => {
  describe("given a ledger of mixed rows and an edge at 1_150", () => {
    it("sums the confirmed, priced rows of that type in the window, one sum per stretch", async () => {
      const store = MemoryBillingStore.create();
      store.gatewaySpend.push(
        spend({ requestId: "req_c", occurredAtMs: 1_200, costNanoUsd: 7 }),
        spend({ requestId: "req_d", occurredAtMs: 1_150, costNanoUsd: 5 }),
        spend({ requestId: "req_b", occurredAtMs: 1_100 }),
        spend({ requestId: "req_a", occurredAtMs: 1_050 }),
        spend({ requestId: "req_other_project", tenantId: "project-z", occurredAtMs: 1_100 }),
        spend({ requestId: "req_free", costNanoUsd: 0, occurredAtMs: 1_100 }),
        spend({ requestId: "req_failed", status: "failed", occurredAtMs: 1_100 }),
        spend({ requestId: "req_chat", requestType: "chat", occurredAtMs: 1_100 }),
        spend({ requestId: "req_before", occurredAtMs: 999 }),
        spend({ requestId: "req_after", occurredAtMs: 2_000 }),
      );
      const repository = MemoryBillingGatewaySpendRepository.create(store);

      const found = await repository.findSpendSumsByRequestType({
        tenantIds: ["project-a"],
        requestType: "pii_redaction",
        fromMs: 1_000,
        toMs: 2_000,
        edgesMs: [1_000, 1_150, 2_000],
      });

      expect(found).toEqual([
        { stretch: 1, firstOccurredAtMs: 1_050, costNanoUsd: 20 },
        { stretch: 2, firstOccurredAtMs: 1_150, costNanoUsd: 12 },
      ]);
    });
  });

  describe("given one stretch holding rows on two UTC days", () => {
    it("answers one sum per day, oldest first", async () => {
      const day = 86_400_000;
      const store = MemoryBillingStore.create();
      store.gatewaySpend.push(
        spend({ requestId: "req_next_day", occurredAtMs: day + 5, costNanoUsd: 3 }),
        spend({ requestId: "req_first_late", occurredAtMs: day - 5, costNanoUsd: 2 }),
        spend({ requestId: "req_first", occurredAtMs: 10, costNanoUsd: 1 }),
      );
      const repository = MemoryBillingGatewaySpendRepository.create(store);

      const found = await repository.findSpendSumsByRequestType({
        tenantIds: ["project-a"],
        requestType: "pii_redaction",
        fromMs: 0,
        edgesMs: [0],
      });

      expect(found).toEqual([
        { stretch: 1, firstOccurredAtMs: 10, costNanoUsd: 3 },
        { stretch: 1, firstOccurredAtMs: day + 5, costNanoUsd: 3 },
      ]);
    });
  });
});

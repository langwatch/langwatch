// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The memory twin of billing's row-by-row spend read answers as the ClickHouse read does.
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

describe("MemoryBillingGatewaySpendRepository.findSpendRowsByRequestType", () => {
  describe("given a ledger of mixed rows", () => {
    it("answers the confirmed, priced rows of that type in the window, by time then request id", async () => {
      const store = MemoryBillingStore.create();
      store.gatewaySpend.push(
        spend({ requestId: "req_c", occurredAtMs: 1_200 }),
        spend({ requestId: "req_b", occurredAtMs: 1_100 }),
        spend({ requestId: "req_a", occurredAtMs: 1_100 }),
        spend({ requestId: "req_other_project", tenantId: "project-z", occurredAtMs: 1_100 }),
        spend({ requestId: "req_free", costNanoUsd: 0, occurredAtMs: 1_100 }),
        spend({ requestId: "req_failed", status: "failed", occurredAtMs: 1_100 }),
        spend({ requestId: "req_chat", requestType: "chat", occurredAtMs: 1_100 }),
        spend({ requestId: "req_before", occurredAtMs: 999 }),
        spend({ requestId: "req_after", occurredAtMs: 2_000 }),
      );
      const repository = MemoryBillingGatewaySpendRepository.create(store);

      const found = await repository.findSpendRowsByRequestType({
        tenantIds: ["project-a"],
        requestType: "pii_redaction",
        fromMs: 1_000,
        toMs: 2_000,
      });

      expect(found.map(({ requestId }) => requestId)).toEqual(["req_a", "req_b", "req_c"]);
      expect(found[0]).toEqual({ requestId: "req_a", occurredAtMs: 1_100, costNanoUsd: 10 });
    });
  });
});

/**
 * @see enterprise/modules/billing/specs/billing.feature
 */
import { type QueryRequest, TenantGuard } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseBillingGatewaySpendRepository } from "../clickhouse.billing-gateway-spend.repository.ts";

function ledger(sum: unknown) {
  const requests: QueryRequest[] = [];
  const clickhouse = clickHouseQueryClientDouble({
    query: async (request: QueryRequest) => {
      requests.push(request);
      return { rows: [{ CostNanoUSD: sum }] } as never;
    },
  });

  return { requests, repository: ClickHouseBillingGatewaySpendRepository.create(clickhouse) };
}

describe("ClickHouseBillingGatewaySpendRepository", () => {
  describe("when billing sums an organization's spend", () => {
    /** @scenario "Billing's spend read binds exactly the organization's projects" */
    it("reads gateway_spend FINAL with one bound tenant per project, which the guard admits", async () => {
      const { requests, repository } = ledger("1500");

      const total = await repository.sumSpendNanoUsdByRequestType({
        tenantIds: ["project-a", "project-b"],
        requestType: "instant_eval",
        fromMs: 1_000,
        toMs: 2_000,
      });

      expect(total).toBe(1500);
      const [request] = requests;
      expect(request?.table).toBe("gateway_spend");
      expect(request?.sql).toContain("FROM gateway_spend FINAL");
      expect(request?.sql).toContain("TenantId IN ({tenant0:String}, {tenant1:String})");
      expect(request?.sql).toContain("Status = 'confirmed'");
      expect(request?.params).toMatchObject({
        tenant0: "project-a",
        tenant1: "project-b",
        requestType: "instant_eval",
        fromMs: 1_000,
        toMs: 2_000,
      });
      expect(() => new TenantGuard().assert(request!)).not.toThrow();
    });
  });

  describe("when the organization has no projects", () => {
    /** @scenario "Billing sums one request type's confirmed spend from gateway's shared ledger" */
    it("answers zero without a read", async () => {
      const { requests, repository } = ledger("99");

      await expect(
        repository.sumSpendNanoUsdByRequestType({ tenantIds: [], requestType: "instant_eval" }),
      ).resolves.toBe(0);
      expect(requests).toHaveLength(0);
    });
  });
});

describe("ClickHouseBillingGatewaySpendRepository.findSpendSumsByRequestType", () => {
  function sums(answer: Record<string, unknown>[]) {
    const requests: QueryRequest[] = [];
    const clickhouse = clickHouseQueryClientDouble({
      query: async (request: QueryRequest) => {
        requests.push(request);
        return { rows: answer } as never;
      },
    });
    return { requests, repository: ClickHouseBillingGatewaySpendRepository.create(clickhouse) };
  }
  const EDGES = [1_000, 1_550, 2_000];

  describe("when billing reads an organization's priced spend per stretch", () => {
    it("sums confirmed, priced rows FINAL per stretch in ClickHouse, one bound tenant per project", async () => {
      const { requests, repository } = sums([
        { Stretch: "1", FirstOccurredAtMs: "1500", CostNanoUsdText: "250" },
        { Stretch: 2, FirstOccurredAtMs: 1600, CostNanoUsdText: 40 },
      ]);

      const found = await repository.findSpendSumsByRequestType({
        tenantIds: ["project-a", "project-b"],
        requestType: "pii_redaction",
        fromMs: 1_000,
        toMs: 2_000,
        edgesMs: EDGES,
      });

      expect(found).toEqual([
        { stretch: 1, firstOccurredAtMs: 1500, costNanoUsd: 250 },
        { stretch: 2, firstOccurredAtMs: 1600, costNanoUsd: 40 },
      ]);
      const [request] = requests;
      expect(request?.table).toBe("gateway_spend");
      expect(request?.sql).toContain("FROM gateway_spend FINAL");
      expect(request?.sql).toContain("TenantId IN ({tenant0:String}, {tenant1:String})");
      expect(request?.sql).toContain("Status = 'confirmed'");
      expect(request?.sql).toContain("CostNanoUSD > 0");
      expect(request?.sql).toMatch(/sum\(CostNanoUSD\)/);
      expect(request?.sql).toMatch(/GROUP BY\s+Stretch/);
      expect(request?.sql).not.toContain("GatewayRequestId");
      expect(request?.params).toMatchObject({
        tenant0: "project-a",
        tenant1: "project-b",
        requestType: "pii_redaction",
        fromMs: 1_000,
        toMs: 2_000,
        edgesMs: EDGES,
      });
      expect(() => new TenantGuard().assert(request!)).not.toThrow();
    });

    it("leaves the window open at the top when no end is given", async () => {
      const { requests, repository } = sums([]);

      await repository.findSpendSumsByRequestType({
        tenantIds: ["project-a"],
        requestType: "pii_redaction",
        fromMs: 1_000,
        edgesMs: EDGES,
      });

      expect(requests[0]?.sql).not.toContain("{toMs:Int64}");
      expect(requests[0]?.params).not.toHaveProperty("toMs");
    });

    it("refuses a sum whose shape drifted rather than counting it", async () => {
      const { repository } = sums([{ Stretch: 1, FirstOccurredAtMs: "soon" }]);

      await expect(
        repository.findSpendSumsByRequestType({
          tenantIds: ["project-a"],
          requestType: "pii_redaction",
          fromMs: 1_000,
          edgesMs: EDGES,
        }),
      ).rejects.toThrow("FirstOccurredAtMs");
    });
  });

  describe("when the organization has no projects", () => {
    it("answers no sums without a read", async () => {
      const { requests, repository } = sums([
        { Stretch: 0, FirstOccurredAtMs: 1, CostNanoUsdText: 1 },
      ]);

      await expect(
        repository.findSpendSumsByRequestType({
          tenantIds: [],
          requestType: "pii_redaction",
          fromMs: 0,
          edgesMs: EDGES,
        }),
      ).resolves.toEqual([]);
      expect(requests).toHaveLength(0);
    });
  });
});

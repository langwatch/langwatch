/**
 * @vitest-environment node
 *
 * The Models ledger read spans every project of one organisation. It runs through the real tenant
 * guard here, so a statement the guard would refuse on a live stack fails this test.
 */
import { TenantGuard } from "@langwatch/clickhouse-client";
import { describe, expect, it } from "vitest";

import { ClickHouseGatewayLangWatchModelsSpendRepository } from "../clickhouse.gateway-langwatch-models-spend.repository.ts";
import type { GatewayClickHouseClient } from "../clickhouse.gateway-session.store.ts";

const PROJECTS = ["project-a", "project-b"];

type Statement = Parameters<GatewayClickHouseClient["query"]>[0];

function guardedRepository() {
  const guard = new TenantGuard();
  const statements: Statement[] = [];
  const repository = ClickHouseGatewayLangWatchModelsSpendRepository.create(async (tenantId) => ({
    query: async (input) => {
      guard.assert({
        tenantId,
        sql: input.query,
        params: input.query_params,
        ...(input.tenantIds ? { tenantIds: input.tenantIds } : {}),
        SKIP_TENANT_CHECK: input.SKIP_TENANT_CHECK,
      });
      statements.push(input);
      return { json: async () => [] };
    },
    insert: async () => undefined,
  }));
  return { repository, statements };
}

describe("ClickHouseGatewayLangWatchModelsSpendRepository across an organisation's projects", () => {
  describe("when the organisation has two projects", () => {
    it("reads the ledger as one guarded statement naming both projects", async () => {
      const { repository, statements } = guardedRepository();

      await repository.findGroups({ tenantIds: PROJECTS, fromMs: 0, toMs: 1 });

      expect(statements).toHaveLength(1);
      expect(statements[0]?.tenantIds).toEqual(PROJECTS);
      expect(statements[0]?.query).toContain("TenantId IN (");
      expect(statements[0]?.SKIP_TENANT_CHECK).toBeUndefined();
    });
  });
});

/**
 * The staff read of spend per day reads one organisation's projects as tenant-set statements, a
 * chunk of 1,000 projects at a time and one chunk after another, through the real tenant guard.
 * @see modules/staff-access/specs/staff-access-functions-activity.feature
 */
import { TenantGuard } from "@langwatch/clickhouse-client";
import { describe, expect, it } from "vitest";

import type { GatewayClickHouseClient } from "../clickhouse.gateway-session.store.ts";
import { ClickHouseGatewaySpendEventsRepository } from "../clickhouse.gateway-spend-events.repository.ts";

const PROJECTS = Array.from({ length: 2_500 }, (_, index) => `project-${index}`);
const DAY = Date.UTC(2026, 10, 2);

type Statement = Parameters<GatewayClickHouseClient["query"]>[0];

function recordingRepository() {
  const guard = new TenantGuard();
  const statements: Statement[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const repository = ClickHouseGatewaySpendEventsRepository.create(async (tenantId) => ({
    query: async (input) => {
      guard.assert({
        tenantId,
        sql: input.query,
        params: input.query_params,
        ...(input.tenantIds ? { tenantIds: input.tenantIds } : {}),
        SKIP_TENANT_CHECK: input.SKIP_TENANT_CHECK,
      });
      statements.push(input);
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      const [first] = input.tenantIds ?? [tenantId];
      const row = {
        TenantId: first,
        DayMs: String(DAY),
        VirtualKeyId: "vk-1",
        ProviderKey: "provider-1",
        Requests: "3",
        Failed: "1",
        SpendNanoUsd: "2000000000",
      };
      return { json: async () => JSON.parse(JSON.stringify([row])) };
    },
    insert: async () => {
      throw new Error("a count read must not write");
    },
  }));
  return { repository, statements, mostInFlight: () => mostInFlight };
}

describe("ClickHouseGatewaySpendEventsRepository.findDailyKeySpend", () => {
  describe("when the organisation has 2,500 projects", () => {
    /** @scenario "org.activity_weekly reads a large organization's projects in sets of at most 1,000" */
    it("reads them in 3 guarded tenant-set statements of at most 1,000, one after another", async () => {
      const { repository, statements, mostInFlight } = recordingRepository();

      const rows = await repository.findDailyKeySpend({
        projectIds: PROJECTS,
        since: DAY,
        until: DAY + 86_400_000,
      });

      expect(statements).toHaveLength(3);
      expect(statements.map((statement) => statement.tenantIds?.length)).toEqual([
        1_000, 1_000, 500,
      ]);
      expect(statements.flatMap((statement) => statement.tenantIds ?? [])).toEqual(PROJECTS);
      expect(mostInFlight()).toBe(1);
      expect(rows.map((row) => row.projectId)).toEqual([
        "project-0",
        "project-1000",
        "project-2000",
      ]);
      expect(rows[0]).toEqual({
        projectId: "project-0",
        day: DAY,
        virtualKeyId: "vk-1",
        providerId: "provider-1",
        requests: 3,
        failedRequests: 1,
        spendUsd: 2,
      });
    });
  });

  describe("when a project is named twice", () => {
    it("reads it once", async () => {
      const { repository, statements } = recordingRepository();

      await repository.findDailyKeySpend({
        projectIds: ["project-a", "project-a"],
        since: DAY,
        until: DAY + 1,
      });

      expect(statements.map((statement) => statement.tenantIds)).toEqual([["project-a"]]);
    });
  });

  describe("when no project is named", () => {
    it("reads nothing", async () => {
      const { repository, statements } = recordingRepository();

      const rows = await repository.findDailyKeySpend({ projectIds: [], since: DAY, until: DAY });

      expect(rows).toEqual([]);
      expect(statements).toHaveLength(0);
    });
  });
});

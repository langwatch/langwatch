/** Spec: specs/self-hosting/connected-services/usage-report.feature */
import {
  DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_MS,
  type QueryRequest,
} from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

/** The routed client the process composes, keeping every statement it is sent. */
function recordingClient() {
  const sent: QueryRequest[] = [];
  const clickhouse = clickHouseQueryClientDouble({
    async query(request: QueryRequest): Promise<{ rows: unknown[] }> {
      sent.push(request);
      return { rows: [] };
    },
  });
  return { sent, clickhouse };
}

const secondsOf = (request: QueryRequest) => Number(request.settings?.max_execution_time);

describe("ClickHouseMonitorPerformanceRepository.findOnlineRunTallies", () => {
  describe("when the usage report counts a project", () => {
    /** @scenario "Every ClickHouse count of the report ends on its own time limit" */
    it("limits every statement below the request timeout and never retries that limit", async () => {
      const { sent, clickhouse } = recordingClient();

      await ClickHouseMonitorPerformanceRepository.create({
        resolveClient: async (tenantId) => new ClickHouseEvaluationSession(clickhouse, tenantId),
      }).findOnlineRunTallies({ tenantId: "project-1", evaluatorIds: ["monitor-1"], since: 0 });

      expect(sent).toHaveLength(1);
      for (const request of sent) {
        expect(secondsOf(request) * 1_000).toBeLessThan(DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_MS);
        expect(request.retryOnTimeout).toBe(false);
      }
    });
  });
});

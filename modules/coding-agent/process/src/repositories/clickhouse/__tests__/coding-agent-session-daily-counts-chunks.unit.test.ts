/**
 * The staff read of coding agent sessions per day reads one organization's projects as
 * tenant-set statements, a chunk of 1,000 projects at a time and one chunk after another, its
 * id-index bound included, through the real tenant guard.
 * @see modules/staff-access/specs/staff-access-functions-activity.feature
 */
import {
  type QueryRequest,
  SHARED_CLICKHOUSE_TARGET,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { TestClock } from "../../../__tests__/fixtures/coding-agent.fixture.ts";
import { NoopCodingAgentReadMetricsService } from "../../../__tests__/support/coding-agent-read-metrics-noop.service.ts";
import { CodingAgentSessionClickHouseRepository } from "../clickhouse.coding-agent-session.repository.ts";

const PROJECTS = Array.from({ length: 2_500 }, (_, index) => `project-${index}`);
const DAY = Date.UTC(2026, 10, 2);

function recordingRepository({ indexReady }: { indexReady: boolean }) {
  const guard = new TenantGuard();
  const requests: QueryRequest[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const clickhouse = clickHouseQueryClientDouble({
    targetOf: async () => SHARED_CLICKHOUSE_TARGET,
    idIndexes: () => ({ isReady: () => indexReady }),
    query: async (request: QueryRequest) => {
      guard.assert(request);
      requests.push(request);
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      if (request.table !== "coding_agent_sessions") {
        return { rows: [{ n: 1, fromMs: DAY, toMs: DAY + 1_000 }] };
      }
      const [first] = request.tenantIds ?? [request.tenantId];
      return {
        rows: [
          { TenantId: first, DayMs: String(DAY), Agent: "claude_code", Sessions: "4", Users: "2" },
        ],
      };
    },
  });
  const repository = CodingAgentSessionClickHouseRepository.create({
    clickhouse,
    defaultTraceRetentionDays: 30,
    metrics: NoopCodingAgentReadMetricsService.create(),
    clock: new TestClock(),
  });
  return { repository, requests, mostInFlight: () => mostInFlight };
}

const sessionReads = (requests: QueryRequest[]) =>
  requests.filter((request) => request.table === "coding_agent_sessions");

describe("CodingAgentSessionClickHouseRepository.findDailySessionCounts", () => {
  describe("when the organization has 2,500 projects and the id index is ready", () => {
    /** @scenario "org.activity_weekly reads a large organization's projects in sets of at most 1,000" */
    it("reads them in 3 guarded tenant-set reads of at most 1,000, each after its bound, one after another", async () => {
      const { repository, requests, mostInFlight } = recordingRepository({ indexReady: true });

      const counts = await repository.findDailySessionCounts({
        projectIds: PROJECTS,
        since: DAY,
        until: DAY + 86_400_000,
      });

      expect(requests).toHaveLength(6);
      expect(requests.map((request) => request.tenantIds?.length)).toEqual([
        1_000, 1_000, 1_000, 1_000, 500, 500,
      ]);
      expect(sessionReads(requests).flatMap((request) => request.tenantIds ?? [])).toEqual(
        PROJECTS,
      );
      expect(mostInFlight()).toBe(1);
      expect(counts).toEqual(
        ["project-0", "project-1000", "project-2000"].map((projectId) => ({
          projectId,
          day: DAY,
          agent: "claude_code",
          sessions: 4,
          users: 2,
        })),
      );
    });
  });

  describe("when the organization has 2,500 projects and the id index is not ready", () => {
    it("reads them in 3 guarded tenant-set reads with no bound read", async () => {
      const { repository, requests } = recordingRepository({ indexReady: false });

      await repository.findDailySessionCounts({
        projectIds: PROJECTS,
        since: DAY,
        until: DAY + 86_400_000,
      });

      expect(requests).toHaveLength(3);
      expect(sessionReads(requests)).toHaveLength(3);
    });
  });

  describe("when no project is named", () => {
    it("reads nothing", async () => {
      const { repository, requests } = recordingRepository({ indexReady: true });

      const counts = await repository.findDailySessionCounts({
        projectIds: [],
        since: DAY,
        until: DAY,
      });

      expect(counts).toEqual([]);
      expect(requests).toHaveLength(0);
    });
  });
});

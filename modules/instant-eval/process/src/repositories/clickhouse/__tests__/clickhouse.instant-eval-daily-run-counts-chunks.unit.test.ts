/**
 * The staff read of Instant Eval runs per day reads one organisation's projects as tenant-set
 * statements, a chunk of 1,000 projects at a time and one chunk after another, through the
 * session the process composes and the real tenant guard.
 * @see modules/staff-access/specs/staff-access-functions-activity.feature
 */
import { TenantGuard } from "@langwatch/clickhouse-client";
import { describe, expect, it } from "vitest";

import { ClickHouseInstantEvalRunRepository } from "../clickhouse.instant-eval-run.repository.ts";
import {
  ClickHouseInstantEvalSession,
  type InstantEvalClickHouseMember,
} from "../clickhouse.instant-eval-session.store.ts";

const PROJECTS = Array.from({ length: 2_500 }, (_, index) => `project-${index}`);
const DAY = Date.UTC(2026, 10, 2);

type Statement = Parameters<InstantEvalClickHouseMember["query"]>[0];

function recordingRepository() {
  const guard = new TenantGuard();
  const statements: Statement[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const member: InstantEvalClickHouseMember = {
    command: async () => undefined,
    mutate: async () => undefined,
    query: async (request) => {
      guard.assert(request);
      statements.push(request);
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      const [first] = request.tenantIds ?? [request.tenantId];
      const row = (status: string, errorCode: string, runs: string) => ({
        TenantId: first,
        DayMs: String(DAY),
        Status: status,
        ErrorCode: errorCode,
        Runs: runs,
        Judged: "10",
        Largest: "8",
        PriceUsd: "0.5",
        LastMs: String(DAY + 1_000),
      });
      return {
        rows: JSON.parse(
          JSON.stringify([row("FINISHED", "", "2"), row("FAILED", "provider_rate_limited", "1")]),
        ),
      };
    },
    insert: async () => {
      throw new Error("a count read must not write");
    },
  };
  const repository = ClickHouseInstantEvalRunRepository.create({
    resolveClient: async (tenantId) => new ClickHouseInstantEvalSession(member, tenantId),
  });
  return { repository, statements, mostInFlight: () => mostInFlight };
}

describe("ClickHouseInstantEvalRunRepository.findDailyRunCounts", () => {
  describe("when the organisation has 2,500 projects", () => {
    /** @scenario "org.activity_weekly reads a large organization's projects in sets of at most 1,000" */
    it("reads them in 3 guarded tenant-set statements of at most 1,000, one after another", async () => {
      const { repository, statements, mostInFlight } = recordingRepository();

      const days = await repository.findDailyRunCounts({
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
      expect(days.map((day) => day.projectId)).toEqual([
        "project-0",
        "project-1000",
        "project-2000",
      ]);
      expect(days[0]).toEqual({
        projectId: "project-0",
        day: DAY,
        runs: 3,
        judgedRows: 20,
        largestRun: 8,
        failedRuns: 1,
        failedByCode: [{ code: "provider_rate_limited", count: 1 }],
        priceUsd: 1,
        lastRunAt: DAY + 1_000,
      });
    });
  });

  describe("when no project is named", () => {
    it("reads nothing", async () => {
      const { repository, statements } = recordingRepository();

      const days = await repository.findDailyRunCounts({ projectIds: [], since: DAY, until: DAY });

      expect(days).toEqual([]);
      expect(statements).toHaveLength(0);
    });
  });
});

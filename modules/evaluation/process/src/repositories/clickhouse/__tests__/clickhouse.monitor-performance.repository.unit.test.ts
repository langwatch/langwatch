import { describe, expect, it, vi } from "vitest";

import type {
  EvaluationClickHouseClient,
  EvaluationClickHouseQuery,
} from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

describe("ClickHouseMonitorPerformanceRepository", () => {
  /** @scenario "Monitor performance uses the same capability" */
  it("keeps the trace-anchored analytics envelope and query safety settings", async () => {
    const requests: Record<string, unknown>[] = [];
    const query = vi.fn(async (request: EvaluationClickHouseQuery) => {
      requests.push(request);
      return {
        json: async <T>() => [
          {
            EvaluatorId: "monitor_1",
            Period: "current",
            Day: "2026-08-25",
            ScoreSum: 1.5,
            ScoreCount: "2",
            PassSum: "0",
            PassCount: "0",
            LabelCounts: [
              ["", "resolved", "__proto__"],
              ["2", "1", "3"],
            ],
          } as T,
        ],
      };
    });
    const client: EvaluationClickHouseClient = {
      insert: async () => undefined,
      query,
    };
    const repository = ClickHouseMonitorPerformanceRepository.create({
      resolveClient: async () => client,
    });

    const buckets = await repository.findBuckets({
      tenantId: "project_1",
      evaluatorIds: ["monitor_1"],
      previousStartMs: 1,
      currentStartMs: 2,
      endMs: 3,
      timeZone: "UTC",
    });
    const { labelCounts, ...totals } = buckets[0]!;

    expect(buckets).toHaveLength(1);
    expect(totals).toEqual({
      evaluatorId: "monitor_1",
      period: "current",
      day: "2026-08-25",
      scoreSum: 1.5,
      scoreCount: 2,
      passSum: 0,
      passCount: 0,
    });
    // A label named "__proto__" stays a label, not the record's prototype.
    expect(Object.entries(labelCounts)).toEqual([
      ["resolved", 1],
      ["__proto__", 3],
    ]);

    const request = requests[0]!;
    expect(request.query).toContain("FROM trace_summaries");
    expect(request.query).toContain("ScheduledAt >=");
    expect(request.clickhouse_settings).toEqual({
      max_bytes_before_external_group_by: "500000000",
      max_execution_time: 15,
    });
  });

  /** @scenario "An online evaluation's chart still loads when the column list cannot be read" */
  it("reads Origin as its default when the column list failed and the target lacks it", async () => {
    const queries: string[] = [];
    const client: EvaluationClickHouseClient = {
      insert: async () => undefined,
      // The live session runs the statement only when json() asks for its rows.
      query: async (request: EvaluationClickHouseQuery) => {
        queries.push(String(request.query));
        const attempt = queries.length;
        return {
          json: async <T>() => {
            if (attempt === 1) {
              throw new Error("Code: 47. Unknown expression identifier `Origin` in scope SELECT");
            }
            return [] as T[];
          },
        };
      },
    };
    const repository = ClickHouseMonitorPerformanceRepository.create({
      resolveClient: async () => client,
    });

    await expect(
      repository.findBuckets({
        tenantId: "project_1",
        evaluatorIds: ["monitor_1"],
        previousStartMs: 1,
        currentStartMs: 2,
        endMs: 3,
        timeZone: "UTC",
      }),
    ).resolves.toEqual([]);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("IsGuardrail, UpdatedAt, ScheduledAt, `Origin`, `ConversationId`");
    expect(queries[1]).toContain("CAST(NULL AS Nullable(String)) AS `Origin`");
    expect(queries[1]).toContain("`ConversationId`");
    expect(queries[1]).not.toContain("AS `ConversationId`");
  });

  it("defaults each refused late column on its own attempt", async () => {
    const queries: string[] = [];
    const client: EvaluationClickHouseClient = {
      insert: async () => undefined,
      query: async (request: EvaluationClickHouseQuery) => {
        queries.push(String(request.query));
        const attempt = queries.length;
        return {
          json: async <T>() => {
            if (attempt === 1) throw new Error("Code: 47. Unknown expression identifier `Origin`");
            if (attempt === 2) {
              throw new Error("Code: 47. Unknown expression identifier `ConversationId`");
            }
            return [] as T[];
          },
        };
      },
    };
    const repository = ClickHouseMonitorPerformanceRepository.create({
      resolveClient: async () => client,
    });

    await expect(
      repository.findBuckets({
        tenantId: "project_1",
        evaluatorIds: ["monitor_1"],
        previousStartMs: 1,
        currentStartMs: 2,
        endMs: 3,
        timeZone: "UTC",
      }),
    ).resolves.toEqual([]);
    expect(queries).toHaveLength(3);
    expect(queries[2]).toContain("CAST(NULL AS Nullable(String)) AS `Origin`");
    expect(queries[2]).toContain("CAST(NULL AS Nullable(String)) AS `ConversationId`");
  });

  it("does not retry a failure that is not the missing Origin column", async () => {
    let calls = 0;
    const client: EvaluationClickHouseClient = {
      insert: async () => undefined,
      query: async () => {
        calls += 1;
        throw new Error("Code: 241. Memory limit exceeded");
      },
    };
    const repository = ClickHouseMonitorPerformanceRepository.create({
      resolveClient: async () => client,
    });

    await expect(
      repository.findBuckets({
        tenantId: "project_1",
        evaluatorIds: ["monitor_1"],
        previousStartMs: 1,
        currentStartMs: 2,
        endMs: 3,
        timeZone: "UTC",
      }),
    ).rejects.toThrow("Memory limit exceeded");
    expect(calls).toBe(1);
  });

  it("does not resolve ClickHouse for an empty monitor set", async () => {
    const resolveClient = vi.fn();
    const repository = ClickHouseMonitorPerformanceRepository.create({
      resolveClient,
    });

    await expect(
      repository.findBuckets({
        tenantId: "project_1",
        evaluatorIds: [],
        previousStartMs: 1,
        currentStartMs: 2,
        endMs: 3,
        timeZone: "UTC",
      }),
    ).resolves.toEqual([]);
    expect(resolveClient).not.toHaveBeenCalled();
  });
});

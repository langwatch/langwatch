import { type ClickHouseQueryClient, detectColdScan } from "@langwatch/clickhouse-client";
import { createTenantId, SecurityError, StoreError } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ClickHouseSuiteRunRepository } from "../clickhouse.suite-run.repository.ts";

const stateRow = {
  SuiteRunId: "run_1",
  BatchRunId: "batch_1",
  ScenarioSetId: "suite:set_1",
  SuiteId: "suite_1",
  Status: "SUCCESS",
  Total: 2,
  StartedCount: 2,
  CompletedCount: 2,
  FailedCount: 0,
  Progress: 2,
  PassRateBps: 10000,
  PassedCount: 2,
  GradedCount: 2,
  CreatedAt: 100,
  UpdatedAt: 200,
  LastEventOccurredAt: 190,
  StartedAt: 110,
  FinishedAt: 190,
};
const projectionRow = {
  ProjectionId: "projection_1",
  TenantId: "project_1",
  Version: "2026-08-25",
  ...stateRow,
};
const { LastEventOccurredAt: _legacyLastEventOccurredAt, ...stateReadRow } = stateRow;

/**
 * The process's one ClickHouse client, stood in for. Nothing here resolves an
 * endpoint: the repository names its tenant on every statement and the client
 * routes it, which is what these cases assert.
 */
function setup(rows: unknown[] = [stateReadRow]) {
  const query = vi.fn().mockResolvedValue({ rows });
  const insert = vi.fn().mockResolvedValue(undefined);
  const repository = ClickHouseSuiteRunRepository.create({
    clickhouse: createApiFixture<ClickHouseQueryClient>({ query, insert }),
    defaultRetentionDays: () => 30,
  });
  return { repository, query, insert };
}

/** What a read hands the client, as far as these cases look at it. */
type SentQuery = {
  sql: string;
  SKIP_COLD_SCAN_CHECK?: boolean;
  idBound?: unknown;
};

describe("ClickHouseSuiteRunRepository", () => {
  /** Every write names the tenant the client routes it by. */
  it("names the tenant on the batch it writes", async () => {
    const { repository, insert } = setup([]);
    await repository.storeProjectionBatch(
      [
        {
          id: "projection_2",
          aggregateId: "batch_1",
          tenantId: createTenantId("project_1"),
          version: "2026-08-25",
          data: stateRow,
        },
      ],
      { tenantId: createTenantId("project_1") },
    );
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "project_1", table: "suite_runs" }),
    );
  });

  /** @scenario "Every single-row projection write waits for its flush" */
  it("reads and writes the same row shape used by the Eventing fold store", async () => {
    const { repository, insert } = setup([projectionRow]);
    await expect(
      repository.findProjection("batch_1", { tenantId: createTenantId("project_1") }),
    ).resolves.toMatchObject({
      id: "projection_1",
      aggregateId: "batch_1",
      tenantId: "project_1",
      version: "2026-08-25",
      data: stateRow,
    });

    await repository.storeProjection(
      {
        id: "projection_2",
        aggregateId: "batch_1",
        tenantId: createTenantId("project_1"),
        version: "2026-08-25",
        data: stateRow,
      },
      {
        tenantId: createTenantId("project_1"),
        metadata: { retentionPolicy: { scenarios: 14 } },
      },
    );
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        table: "suite_runs",
        settings: { async_insert: 1, wait_for_async_insert: 1 },
      }),
    );
    expect(insert.mock.calls[0]?.[0]?.rows[0]).toMatchObject({
      LastEventOccurredAt: new Date(stateRow.LastEventOccurredAt),
      _retention_days: 14,
    });
  });

  it("wraps ClickHouse failures instead of silently succeeding", async () => {
    const repository = ClickHouseSuiteRunRepository.create({
      clickhouse: createApiFixture<ClickHouseQueryClient>({
        query: async () => {
          throw new Error("clickhouse unavailable");
        },
        insert: async () => {},
      }),
      defaultRetentionDays: () => 30,
    });
    await expect(
      repository.findProjection("b", { tenantId: createTenantId("p") }),
    ).rejects.toBeInstanceOf(StoreError);
  });

  it("rejects a projection written for another tenant", async () => {
    const { repository } = setup([]);
    await expect(
      repository.storeProjection(
        {
          id: "projection_2",
          aggregateId: "batch_1",
          tenantId: createTenantId("other"),
          version: "2026-08-25",
          data: stateRow,
        },
        { tenantId: createTenantId("project_1") },
      ),
    ).rejects.toBeInstanceOf(SecurityError);
  });

  it("uses the blocking async-insert mode for projection batches", async () => {
    const { repository, insert } = setup([]);
    await repository.storeProjectionBatch([], {
      tenantId: createTenantId("project_1"),
      metadata: { retentionPolicy: { scenarios: 14 } },
    });
    expect(insert).not.toHaveBeenCalled();

    await repository.storeProjectionBatch(
      [
        {
          id: "projection_2",
          aggregateId: "batch_1",
          tenantId: createTenantId("project_1"),
          version: "2026-08-25",
          data: stateRow,
        },
      ],
      { tenantId: createTenantId("project_1") },
    );
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: { async_insert: 1, wait_for_async_insert: 1 },
        rows: [expect.objectContaining({ _retention_days: 30 })],
      }),
    );
  });

  describe("given the replay sweep for a tenant's open runs", () => {
    /** @scenario "A tenant's open suite-run sweep is a declared full scan" */
    it("declares a full scan, since a run started in any week can still be open", async () => {
      const { repository, query } = setup([stateReadRow]);

      await repository.findOpenRuns({ tenantId: "project_1" });

      expect(query).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: "project_1", SKIP_COLD_SCAN_CHECK: true }),
      );
    });
  });

  describe("given a run view polling one plan's held-back runs", () => {
    /** @scenario "A capped suite run lists the runs it has not queued yet" */
    it("reads that set's open runs within a time bound, never the tenant's whole history", async () => {
      const { repository, query } = setup([stateReadRow]);

      await repository.findOpenRunsOfSet({
        tenantId: "project_1",
        scenarioSetId: "suite:set_1",
        startedAfterMs: 1_000,
      });

      const [request] = query.mock.calls[0] as [SentQuery];
      expect(request).toMatchObject({
        tenantId: "project_1",
        params: { scenarioSetId: "suite:set_1", startedAfterMs: 1_000 },
      });
      expect(request.SKIP_COLD_SCAN_CHECK).toBeUndefined();
      expect(detectColdScan(request.sql)).toBeNull();
    });

    it("bounds a read of stopped runs by their batch ids' index, not a full scan", async () => {
      const { repository, query } = setup([stateReadRow]);

      await repository.findRunsOfBatches({ tenantId: "project_1", batchRunIds: ["batch_1"] });

      const [request] = query.mock.calls[0] as [SentQuery];
      expect(request.SKIP_COLD_SCAN_CHECK).toBeUndefined();
      expect(request.idBound).toEqual({ fallback: "unbounded" });
      expect(request.sql).toContain("{{idBound:suite_runs.BatchRunId:batchRunIds:t}}");
      expect(request.sql).toContain("{{idBound:suite_runs.BatchRunId:batchRunIds}}");
    });
  });
});

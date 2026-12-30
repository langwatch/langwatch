/**
 * @see specs/experiment-result-feedback.feature
 * @integration
 * @vitest-environment node
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startMigratedClickHouse } from "../../../__tests__/support/migrated-clickhouse.fixture.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../memory/memory.experiment.repositories.ts";
import {
  ClickHouseExperimentRunRepository,
  TRACE_LOOKUP_RUNS,
} from "../clickhouse.experiment-run.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const tenantId = `test-stored-cells-${tag}`;
const otherTenantId = `test-stored-cells-other-${tag}`;
const experimentId = "experiment";
const runId = "run";

let clickHouse: ClickHouseClient;
let repository: ClickHouseExperimentRunRepository;

const now = () => new Date().toISOString().replace("T", " ").replace("Z", "");
const at = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

const target = (overrides: Record<string, unknown>) => ({
  ProjectionId: randomUUID(),
  TenantId: tenantId,
  RunId: runId,
  ExperimentId: experimentId,
  RowIndex: 0,
  TargetId: "target_a",
  ResultType: "target",
  DatasetEntry: '{"question":"Hi"}',
  Predicted: '{"output":"Hello"}',
  TraceId: null,
  OccurredAt: now(),
  ...overrides,
});

describe.skipIf(!clickHouseUrl)("reading a run's stored cells (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    repository = ClickHouseExperimentRunRepository.create({
      workflowVersions: MemoryExperimentWorkflowVersionRepository.create(),
      resolveClient: async () => ({
        query: (input) =>
          clickHouse.query({
            query: input.query.replace(/\{\{idBound:[^}]*\}\}/g, ""),
            query_params: input.query_params,
            format: "JSONEachRow",
          }) as never,
      }),
      tupleParam: (values) => ClickHouseExperimentRunRepository.tupleParam(values),
      telemetry: ClickHouseExperimentRunRepository.loggedTelemetry(),
    });
    await clickHouse.insert({
      table: "experiment_runs",
      values: [tenantId, otherTenantId].map((TenantId) => ({
        TenantId,
        RunId: runId,
        ExperimentId: experimentId,
        Total: 3,
        Progress: 3,
        Targets: "[]",
        CreatedAt: now(),
        UpdatedAt: now(),
      })),
      format: "JSONEachRow",
    });
    await clickHouse.insert({
      table: "experiment_run_items",
      values: [
        target({ RowIndex: 0, TraceId: "trace_0" }),
        target({ RowIndex: 1 }),
        target({ RowIndex: 2, TargetId: "target_b", TraceId: "trace_2" }),
        target({ RowIndex: 1, ResultType: "evaluator", EvaluatorId: "judge", Predicted: null }),
        target({ TenantId: otherTenantId, RowIndex: 1, Predicted: '{"output":"Other"}' }),
      ],
      format: "JSONEachRow",
    });
  });

  afterAll(async () => {
    for (const tenant of [tenantId, otherTenantId]) {
      await clickHouse.command({
        query: "ALTER TABLE experiment_run_items DELETE WHERE TenantId = {tenant:String}",
        query_params: { tenant },
      });
      await clickHouse.command({
        query: "ALTER TABLE experiment_runs DELETE WHERE TenantId = {tenant:String}",
        query_params: { tenant },
      });
    }
  });

  /** @scenario "A run's stored cells are read by row and by trace" */
  it("returns only the target results on the rows or traces asked for", async () => {
    const cells = await repository.findStoredCells({
      tenantId,
      experimentId,
      runId,
      rowIndices: [1],
      traceIds: ["trace_2", "trace_unknown"],
    });

    expect(
      cells
        .map((cell) => [cell.rowIndex, cell.targetId, cell.traceId])
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([
      [1, "target_a", null],
      [2, "target_b", "trace_2"],
    ]);
    expect(cells[0]?.predicted).toEqual({ output: "Hello" });
    expect(cells[0]?.entry).toEqual({ question: "Hi" });
  });

  /** @scenario "A run's stored cells are read by row and by trace" */
  it("reads a tenant's own cell and never another tenant's for the same row", async () => {
    const cells = await repository.findStoredCells({
      tenantId: otherTenantId,
      experimentId,
      runId,
      rowIndices: [1],
      traceIds: [],
    });

    expect(cells.map((cell) => cell.predicted)).toEqual([{ output: "Other" }]);
  });

  /** @scenario "A run's stored cells are read by row and by trace" */
  it("reads every row of a request larger than one lookup", async () => {
    const rows = Array.from({ length: 1100 }, (_, index) => 100 + index);
    await clickHouse.insert({
      table: "experiment_run_items",
      values: rows.map((RowIndex) => target({ RowIndex, TargetId: "target_bulk" })),
      format: "JSONEachRow",
    });

    const cells = await repository.findStoredCells({
      tenantId,
      experimentId,
      runId,
      rowIndices: rows,
      traceIds: [],
    });

    expect(cells.filter((cell) => cell.targetId === "target_bulk")).toHaveLength(rows.length);
  });

  /** @scenario "A rerun that replaces a cell reads back only the newest version" */
  it("returns one cell, the newest, when a rerun wrote the same cell again", async () => {
    const older = new Date(Date.now() - 2000).toISOString().replace("T", " ").replace("Z", "");
    await clickHouse.insert({
      table: "experiment_run_items",
      values: [
        target({
          RowIndex: 40,
          TraceId: "trace_old",
          Predicted: '{"output":"Old"}',
          OccurredAt: older,
        }),
        target({ RowIndex: 40, TraceId: "trace_new", Predicted: '{"output":"New"}' }),
      ],
      format: "JSONEachRow",
    });

    const cells = await repository.findStoredCells({
      tenantId,
      experimentId,
      runId,
      rowIndices: [40],
      traceIds: [],
    });

    expect(cells).toHaveLength(1);
    expect(cells[0]).toMatchObject({ traceId: "trace_new", predicted: { output: "New" } });
  });

  /** @scenario "A cell is found by its trace across the experiment's runs" */
  it("finds a cell by trace and target with its run, and never in another experiment", async () => {
    const found = await repository.findCellOfTrace({
      tenantId,
      experimentId,
      traceId: "trace_2",
      targetId: "target_b",
      rowIndex: 2,
    });
    const foreign = await repository.findCellOfTrace({
      tenantId,
      experimentId: "another_experiment",
      traceId: "trace_2",
      targetId: "target_b",
      rowIndex: 2,
    });

    expect(found).toMatchObject({ runId, cell: { rowIndex: 2, traceId: "trace_2" } });
    expect(foreign).toBeNull();
  });

  describe("when every run was refolded by a replay, in an order unrelated to when they ran", () => {
    /** @scenario "A trace's run is found among the latest runs by their events after a refold" */
    it("looks the trace up in the runs whose events are newest, not the last refolded", async () => {
      const refoldedExperiment = "refolded_experiment";
      const ranAt = Date.parse("2026-12-01T10:00:00.000Z");
      const refoldedAt = Date.parse("2026-12-16T15:50:00.000Z");
      const olderRuns = Array.from({ length: TRACE_LOOKUP_RUNS }, (_, index) => ({
        runId: `older_${index}`,
        lastEventAt: ranAt + index * 1_000,
        updatedAt: refoldedAt + 1_000 + index,
      }));
      const newest = { runId: "newest", lastEventAt: ranAt + 3_600_000, updatedAt: refoldedAt };
      await clickHouse.insert({
        table: "experiment_runs",
        values: [...olderRuns, newest].map((run) => ({
          TenantId: tenantId,
          RunId: run.runId,
          ExperimentId: refoldedExperiment,
          Total: 1,
          Progress: 1,
          Targets: "[]",
          CreatedAt: at(run.lastEventAt - 5_000),
          StartedAt: at(run.lastEventAt - 5_000),
          UpdatedAt: at(run.updatedAt),
          LastEventOccurredAt: at(run.lastEventAt),
        })),
        format: "JSONEachRow",
      });
      await clickHouse.insert({
        table: "experiment_run_items",
        values: [
          target({
            RunId: newest.runId,
            ExperimentId: refoldedExperiment,
            TraceId: "trace_newest",
            OccurredAt: at(newest.lastEventAt - 1_000),
          }),
        ],
        format: "JSONEachRow",
      });

      const found = await repository.findCellOfTrace({
        tenantId,
        experimentId: refoldedExperiment,
        traceId: "trace_newest",
        targetId: "target_a",
        rowIndex: 0,
      });

      expect(found).toMatchObject({ runId: newest.runId, cell: { traceId: "trace_newest" } });
    });
  });
});

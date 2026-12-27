/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Experiment's rows in a GDPR erasure (ADR-217) over the migrated ClickHouse: the erased trace's
 * target result, the verdicts on it and the run row go; other rows and another project's stay.
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { createTenantId } from "@langwatch/eventing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startMigratedClickHouse } from "../../../__tests__/support/migrated-clickhouse.fixture.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../memory/memory.experiment.repositories.ts";
import { ClickhouseExperimentClickHouseRepository } from "../clickhouse.experiment-clickhouse.repository.ts";
import { ClickHouseExperimentRunStateRepository } from "../clickhouse.experiment-run-state.repository.ts";
import { ClickHouseExperimentRunRepository } from "../clickhouse.experiment-run.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const project = `test-experiment-erasure-${tag}`;
const otherProject = `test-experiment-erasure-other-${tag}`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;

let clickHouse: ClickHouseClient;
let repository: ClickHouseExperimentRunRepository;

interface Seeded {
  tenantId: string;
  traceId: string;
}

const item = ({ tenantId, traceId }: Seeded) => ({
  ProjectionId: `${tenantId}:${traceId}:item`,
  TenantId: tenantId,
  RunId: "run",
  ExperimentId: "experiment",
  RowIndex: traceId === erased ? 3 : 4,
  TargetId: "target",
  ResultType: "target",
  TraceId: traceId,
  OccurredAt: new Date().toISOString(),
});

/** The run's verdict rows: RowIndex, target and inputs, by the id each is asserted under. */
const verdicts = [
  { id: "own", RowIndex: 3, TargetId: "target", EvaluationInputs: '{"output":"secret"}' },
  { id: "other-row", RowIndex: 4, TargetId: "target", EvaluationInputs: '{"output":"fine"}' },
  { id: "other-target", RowIndex: 3, TargetId: "target-b", EvaluationInputs: null },
  {
    id: "comparison",
    RowIndex: 3,
    TargetId: "comparison",
    EvaluationInputs: '{"candidates":[{"id":"A","output":"secret"}]}',
  },
  {
    id: "other-comparison",
    RowIndex: 4,
    TargetId: "comparison",
    EvaluationInputs: '{"candidates":[{"id":"A","output":"fine"}]}',
  },
];

const verdictRow = ({
  tenantId,
  verdict: { id, ...columns },
}: {
  tenantId: string;
  verdict: (typeof verdicts)[number];
}) => ({
  ProjectionId: id,
  TenantId: tenantId,
  RunId: "run",
  ExperimentId: "experiment",
  ResultType: "evaluator",
  EvaluatorId: "judge",
  OccurredAt: new Date().toISOString(),
  ...columns,
});

async function verdictsOf({ tenantId }: { tenantId: string }): Promise<string[]> {
  const result = await clickHouse.query({
    query:
      "SELECT ProjectionId AS id FROM experiment_run_items WHERE TenantId = {tenantId:String} AND ResultType = 'evaluator' ORDER BY id",
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return (await result.json<{ id: string }>()).map((row) => row.id);
}

async function runsOf({ tenantId }: { tenantId: string }): Promise<string[]> {
  const result = await clickHouse.query({
    query:
      "SELECT concat(ExperimentId, ':', RunId) AS id FROM experiment_runs WHERE TenantId = {tenantId:String} ORDER BY id",
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return (await result.json<{ id: string }>()).map((row) => row.id);
}

async function itemsOf({ tenantId, traceId }: Seeded): Promise<number> {
  const result = await clickHouse.query({
    query:
      "SELECT toString(count()) AS total FROM experiment_run_items WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}",
    query_params: { tenantId, traceId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

describe.skipIf(!clickHouseUrl)(
  "erasing experiment's run items of traces (real ClickHouse)",
  () => {
    beforeAll(async () => {
      clickHouse = await startMigratedClickHouse();
      repository = ClickHouseExperimentRunRepository.create({
        workflowVersions: MemoryExperimentWorkflowVersionRepository.create(),
        resolveClient: async () => null,
        tupleParam: (values) => ClickHouseExperimentRunRepository.tupleParam(values),
        telemetry: ClickHouseExperimentRunRepository.loggedTelemetry(),
        erasureClient: vendorQueryClient({ vendor: clickHouse, indexes: [] }),
      });
      const seeded: Seeded[] = [
        { tenantId: project, traceId: erased },
        { tenantId: project, traceId: kept },
        { tenantId: otherProject, traceId: erased },
      ];
      await clickHouse.insert({
        table: "experiment_run_items",
        values: seeded.map(item),
        format: "JSONEachRow",
      });
      await clickHouse.insert({
        table: "experiment_run_items",
        values: [project, otherProject].flatMap((tenantId) =>
          verdicts.map((verdict) => verdictRow({ tenantId, verdict })),
        ),
        format: "JSONEachRow",
      });
      await clickHouse.insert({
        table: "experiment_runs",
        values: ["experiment", "other"].map((experimentId) => ({
          ProjectionId: `${experimentId}:run`,
          TenantId: project,
          RunId: "run",
          ExperimentId: experimentId,
          Version: "2026-12-02",
        })),
        format: "JSONEachRow",
      });
    }, 600_000);

    afterAll(async () => {
      await clickHouse?.close();
    });

    const erasedCell = { experimentId: "experiment", runId: "run", index: 3, targetId: "target" };

    it("finds the cells whose result names the trace", async () => {
      await expect(
        repository.findCellsOfTraces({ tenantId: project, traceIds: [erased] }),
      ).resolves.toEqual([erasedCell]);
    });

    /** @scenario The erasure job erases a run's results of the traces and the verdicts on them */
    it("erases the verdicts on the cell and its row's comparison, and keeps the others", async () => {
      await repository.eraseVerdicts({ tenantId: project, cells: [erasedCell] });

      expect(await verdictsOf({ tenantId: project })).toEqual([
        "other-comparison",
        "other-row",
        "other-target",
      ]);
      expect(await verdictsOf({ tenantId: otherProject })).toHaveLength(verdicts.length);
      expect(await itemsOf({ tenantId: project, traceId: erased })).toBe(1);
    });

    it("deletes the run's own row, not another experiment's run of the same id", async () => {
      await ClickHouseExperimentRunStateRepository.create({
        clickhouse: ClickhouseExperimentClickHouseRepository.create(async () => {
          throw new Error("a delete goes through the routed client");
        }),
        defaultRetentionDays: () => 0,
        erasureClient: vendorQueryClient({ vendor: clickHouse, indexes: [] }),
      }).deleteProjection("experiment:run", {
        tenantId: createTenantId(project),
        erasureId: "erasure-1",
      });

      expect(await runsOf({ tenantId: project })).toEqual(["other:run"]);
    });

    /** @scenario The background job erases the trace's rows from storage */
    it("erases the trace's target results, and keeps the run's others", async () => {
      expect(await itemsOf({ tenantId: project, traceId: erased })).toBe(1);

      await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

      expect(await itemsOf({ tenantId: project, traceId: erased })).toBe(0);
      expect(await itemsOf({ tenantId: project, traceId: kept })).toBe(1);
      expect(await itemsOf({ tenantId: otherProject, traceId: erased })).toBe(1);
    });

    it("treats a repeat as a no-op", async () => {
      await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

      expect(await itemsOf({ tenantId: project, traceId: erased })).toBe(0);
      expect(await itemsOf({ tenantId: project, traceId: kept })).toBe(1);
    });
  },
);

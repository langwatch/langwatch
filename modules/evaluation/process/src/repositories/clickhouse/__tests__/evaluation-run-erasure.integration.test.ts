/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Evaluation's part of a GDPR erasure (ADR-217) over the migrated ClickHouse: an erased trace's
 * runs, their by-trace index rows and their events go; a kept trace's and another project's stay.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { startMigratedClickHouse } from "../../../__tests__/support/monitor-performance.fixtures.ts";
import {
  EVALUATION_ID_INDEXES,
  EVALUATION_SECOND_ID_INDEXES,
} from "../clickhouse.evaluation-id-indexes.database.ts";
import { EvaluationRunClickHouseErasureRepository } from "../evaluation-run-erasure.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = generate("test").toString();
const project = `test-evaluation-erasure-${tag}`;
const otherProject = `test-evaluation-erasure-other-${tag}`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;

let clickHouse: ClickHouseClient;
let queryClient: ClickHouseQueryClient;
let erasure: EvaluationRunClickHouseErasureRepository;

const inputsProject = `test-evaluation-erasure-inputs-${tag}`;
const ONLY_ERASED_SHA = "a".repeat(64);
const SHARED_SHA = "b".repeat(64);

/** The marker a run keeps in place of inputs too large to hold inline (ADR-172). */
const offloaded = ({ tenantId, sha256 }: { tenantId: string; sha256: string }) =>
  JSON.stringify({
    __lw_stored_object: {
      id: sha256,
      key: `evaluation-inputs/r90/${tenantId}/${sha256}.json`,
      sizeBytes: 2_000_000,
      sha256,
      preview: "{",
      truncatedPreview: true,
    },
  });

const run = ({
  tenantId,
  traceId,
  evaluationId = `${tenantId}:${traceId}:evaluation`,
  inputs = JSON.stringify({ input: "personal data" }),
}: {
  tenantId: string;
  traceId: string;
  evaluationId?: string;
  inputs?: string;
}) => ({
  ProjectionId: evaluationId,
  TenantId: tenantId,
  EvaluationId: evaluationId,
  Version: "1",
  EvaluatorId: "evaluator",
  EvaluatorType: "test/evaluator",
  TraceId: traceId,
  Status: "processed",
  Inputs: inputs,
  LastProcessedEventId: "event",
});

const event = ({ tenantId, traceId }: { tenantId: string; traceId: string }) => ({
  TenantId: tenantId,
  IdempotencyKey: `${tenantId}:${traceId}`,
  AggregateType: "evaluation",
  AggregateId: `${tenantId}:${traceId}:evaluation`,
  EventId: `${tenantId}:${traceId}:event`,
  EventType: "lw.evaluation.started",
  EventVersion: "1",
  EventTimestamp: Date.now(),
  // A zero occurrence would sit past its retention TTL, which the erase's mutation applies.
  EventOccurredAt: Date.now(),
  EventPayload: JSON.stringify({ inputs: { input: "personal data" } }),
});

async function countOf({
  table,
  where,
  params,
}: {
  table: string;
  where: string;
  params: Record<string, string>;
}): Promise<number> {
  const result = await clickHouse.query({
    query: `SELECT toString(count()) AS total FROM ${table} WHERE ${where}`,
    query_params: params,
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

const runsOf = ({ tenantId, traceId }: { tenantId: string; traceId: string }) =>
  countOf({
    table: "evaluation_runs",
    where: "TenantId = {tenantId:String} AND TraceId = {traceId:String}",
    params: { tenantId, traceId },
  });

const indexRowsOf = ({ tenantId, traceId }: { tenantId: string; traceId: string }) =>
  countOf({
    table: "evaluation_runs_by_trace_id_index",
    where: "TenantId = {tenantId:String} AND TraceId = {traceId:String}",
    params: { tenantId, traceId },
  });

const eventsOf = ({ tenantId, traceId }: { tenantId: string; traceId: string }) =>
  countOf({
    table: "event_log",
    where: "TenantId = {tenantId:String} AND AggregateId = {aggregateId:String}",
    params: { tenantId, aggregateId: `${tenantId}:${traceId}:evaluation` },
  });

describe.skipIf(!clickHouseUrl)("erasing evaluation's rows of traces (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    queryClient = vendorQueryClient({
      vendor: clickHouse,
      indexes: [...EVALUATION_ID_INDEXES, ...EVALUATION_SECOND_ID_INDEXES],
    });
    erasure = EvaluationRunClickHouseErasureRepository.create({
      resolveQueryClient: async () => queryClient,
    });
    const seeded = [
      { tenantId: project, traceId: erased },
      { tenantId: project, traceId: kept },
      { tenantId: otherProject, traceId: erased },
    ];
    await clickHouse.insert({
      table: "evaluation_runs",
      values: seeded.map(run),
      format: "JSONEachRow",
    });
    await clickHouse.insert({
      table: "event_log",
      values: seeded.map(event),
      format: "JSONEachRow",
    });
    const marker = (sha256: string) => offloaded({ tenantId: inputsProject, sha256 });
    await clickHouse.insert({
      table: "evaluation_runs",
      values: [
        run({
          tenantId: inputsProject,
          traceId: erased,
          evaluationId: "only",
          inputs: marker(ONLY_ERASED_SHA),
        }),
        run({
          tenantId: inputsProject,
          traceId: erased,
          evaluationId: "shared",
          inputs: marker(SHARED_SHA),
        }),
        run({
          tenantId: inputsProject,
          traceId: kept,
          evaluationId: "kept",
          inputs: marker(SHARED_SHA),
        }),
      ],
      format: "JSONEachRow",
    });
  }, 600_000);

  afterAll(async () => {
    if (!clickHouse) return;
    for (const table of ["evaluation_runs", "evaluation_runs_by_trace_id_index", "event_log"]) {
      await clickHouse.command({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId IN {tenants:Array(String)}`,
        query_params: { tenants: [project, otherProject, inputsProject] },
      });
    }
  });

  describe("when an erased trace's runs name offloaded inputs, one also named by a kept trace", () => {
    /** @scenario Deleting forever also erases the evaluated inputs held in file storage */
    it("answers only the object no kept trace's run names", async () => {
      const objects = await erasure.findInputObjectsOnlyOfTraces({
        tenantId: inputsProject,
        traceIds: [erased],
      });

      expect(objects).toEqual([
        {
          key: `evaluation-inputs/r90/${inputsProject}/${ONLY_ERASED_SHA}.json`,
          sha256: ONLY_ERASED_SHA,
        },
      ]);
    });
  });

  describe("when the project's erased trace is erased, twice", () => {
    beforeAll(async () => {
      await erasure.eraseTraces({ tenantId: project, traceIds: [erased] });
      await erasure.eraseTraces({ tenantId: project, traceIds: [erased] });
    }, 120_000);

    /** @scenario The background job erases the trace's rows from storage */
    it("deletes that trace's runs, by-trace index rows and run events", async () => {
      expect(await runsOf({ tenantId: project, traceId: erased })).toBe(0);
      expect(await indexRowsOf({ tenantId: project, traceId: erased })).toBe(0);
      expect(await eventsOf({ tenantId: project, traceId: erased })).toBe(0);
    });

    /** @scenario A late evaluation's delete is sent whatever was sent before */
    it("sends new deletes for an evaluation stored since, and waits for none", async () => {
      const late = { tenantId: project, traceId: erased };
      await clickHouse.insert({
        table: "evaluation_runs",
        values: [run(late)],
        format: "JSONEachRow",
      });
      await clickHouse.insert({ table: "event_log", values: [event(late)], format: "JSONEachRow" });
      const waited = vi.spyOn(queryClient, "mutate");
      const sent = vi.spyOn(queryClient, "sendMutations");

      await erasure.eraseTraces({
        tenantId: project,
        traceIds: [erased],
        evaluationIds: [`${project}:${erased}:evaluation`],
      });

      expect(waited).not.toHaveBeenCalled();
      const tables = sent.mock.calls.flatMap(([{ mutations }]) => mutations.map((m) => m.table));
      expect(tables).toEqual(
        expect.arrayContaining([
          "event_log",
          "evaluation_runs",
          "evaluation_runs_by_trace_id_index",
        ]),
      );
      await vi.waitFor(
        async () => {
          expect(await runsOf(late)).toBe(0);
          expect(await eventsOf(late)).toBe(0);
        },
        { timeout: 30_000, interval: 100 },
      );
    }, 60_000);

    it("keeps the project's other trace and the other project's same trace id", async () => {
      expect(await runsOf({ tenantId: project, traceId: kept })).toBe(1);
      expect(await indexRowsOf({ tenantId: project, traceId: kept })).toBe(1);
      expect(await eventsOf({ tenantId: project, traceId: kept })).toBe(1);
      expect(await runsOf({ tenantId: otherProject, traceId: erased })).toBe(1);
      expect(await eventsOf({ tenantId: otherProject, traceId: erased })).toBe(1);
    });
  });
});

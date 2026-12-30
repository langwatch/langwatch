/**
 * @vitest-environment node
 * Platform labels on a migrated ClickHouse: the store against its memory twin, and the explorer's
 * label filter and Label facet reading SDK and platform labels together.
 * Spec: modules/trace/specs/trace-labels.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  aggregateProof,
  ownProof,
} from "../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  authorizedClickHouseFor,
  traceQueryClientFor,
} from "../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseTraceErasureStorageRepository } from "../../../repositories/clickhouse/clickhouse.trace-erasure-storage.repository.ts";
import { ClickHouseTraceLabelRepository } from "../../../repositories/clickhouse/clickhouse.trace-label.repository.ts";
import { TraceListClickHouseRepository } from "../../../repositories/clickhouse/trace-list.repository.ts";
import { MemoryTraceLabelRepository } from "../../../repositories/memory/memory.trace-label.repository.ts";
import { traceQueryTranslation } from "../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";
import { LABEL_FACET } from "../../facet/repositories/clickhouse/clickhouse.trace-facet-label.repository.ts";
import { TraceLabelService } from "../services/trace-label.service.ts";

const configured = testClickHouseConfigured();
const retention = createApiFixture<DataRetentionApi>({ getRetentionDays: async () => 30 });
const base = Date.now() - 60 * 60 * 1000;
const timeRange = { from: base - 60_000, to: base + 60_000 };

let ch: ClickHouseClient;

beforeAll(async () => {
  if (!configured) return;
  ch = await startMigratedTraceClickHouse();
}, 120_000);

function traceRow({
  tenantId,
  traceId,
  offset,
  labels,
}: {
  tenantId: string;
  traceId: string;
  offset: number;
  labels?: string[];
}) {
  const at = new Date(base + offset);
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: labels ? { "langwatch.labels": JSON.stringify(labels) } : {},
    OccurredAt: at,
    CreatedAt: at,
    UpdatedAt: at,
    LastEventOccurredAt: at,
    ComputedIOSchemaVersion: "v1",
    ComputedInput: "hi",
    ComputedOutput: "done",
    TotalDurationMs: 100,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    Models: ["gpt-5-mini"],
    TraceName: "checkout flow",
  };
}

describe.skipIf(!configured)("the trace label stores", () => {
  /** @scenario "The ClickHouse and memory label stores answer alike" */
  it("list the same current labels after writes and a removal", async () => {
    const tenantId = `test-labels-${nanoid()}`;
    const stores = [
      ClickHouseTraceLabelRepository.create(traceQueryClientFor(ch)),
      MemoryTraceLabelRepository.create(),
    ];
    const answers = [];
    for (const labels of stores) {
      let now = base;
      const service = TraceLabelService.create({ labels, retention, now: () => (now += 10) });
      const trace = { projectId: tenantId, traceId: `trace-${nanoid(6)}` };
      await service.setTraceLabels({ ...trace, source: "trigger_1", add: ["a", "b"] });
      await service.setTraceLabels({ ...trace, source: "trigger_2", add: ["b"] });
      await service.setTraceLabels({ ...trace, source: "trigger_1", remove: ["b"] });
      answers.push(await service.findTraceLabels(trace));
    }

    expect(answers[0]).toEqual([
      { label: "a", source: "trigger_1" },
      { label: "b", source: "trigger_2" },
    ]);
    expect(answers[0]).toEqual(answers[1]);
  });

  it("stores the project's traces retention on each ClickHouse row", async () => {
    const tenantId = `test-labels-retention-${nanoid()}`;
    const service = TraceLabelService.create({
      retention,
      labels: ClickHouseTraceLabelRepository.create(traceQueryClientFor(ch)),
      now: () => base,
    });
    await service.setTraceLabels({ projectId: tenantId, traceId: "t", source: "s", add: ["a"] });

    const result = await ch.query({
      query: `SELECT _retention_days AS days FROM trace_labels WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    expect(await result.json()).toEqual([{ days: 30 }]);
  });
});

describe.skipIf(!configured)("the explorer over SDK and platform labels", () => {
  const tenantId = `test-label-explorer-${nanoid()}`;
  let repo: TraceListClickHouseRepository;

  beforeAll(async () => {
    repo = TraceListClickHouseRepository.create({ clickhouse: authorizedClickHouseFor(ch) });
    await ch.insert({
      table: "trace_summaries",
      values: [
        traceRow({ tenantId, traceId: "sdk", offset: 0, labels: ["needs-review"] }),
        traceRow({ tenantId, traceId: "platform", offset: 1 }),
        traceRow({ tenantId, traceId: "removed", offset: 2 }),
        traceRow({ tenantId, traceId: "plain", offset: 3 }),
      ],
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
    let now = base;
    const service = TraceLabelService.create({
      retention,
      labels: ClickHouseTraceLabelRepository.create(traceQueryClientFor(ch)),
      now: () => (now += 10),
    });
    const write = (traceId: string, input: { add?: string[]; remove?: string[] }) =>
      service.setTraceLabels({ projectId: tenantId, traceId, source: "trigger_1", ...input });
    await write("platform", { add: ["needs-review"] });
    await write("removed", { add: ["needs-review"] });
    await write("removed", { remove: ["needs-review"] });
  }, 120_000);

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["trace_summaries", "trace_labels"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
      });
    }
  });

  async function listed(queryText: string): Promise<string[]> {
    const filterWhere = traceQueryTranslation.translateFilter({ queryText, timeRange });
    if (!filterWhere) throw new Error(`"${queryText}" compiled to no filter`);
    const page = await repo.listAll({
      authorization: ownProof({ projectId: tenantId }),
      timeRange,
      sort: { column: "OccurredAt", direction: "asc" },
      limit: 50,
      offset: 0,
      filterWhere,
    });
    return page.rows.map((row) => row.traceId);
  }

  /** @scenario "The label filter matches a platform label as well as an SDK label" */
  it("lists the SDK-labelled and the platform-labelled trace", async () => {
    expect(await listed("label:needs-review")).toEqual(["sdk", "platform"]);
  });

  /** @scenario "A negated label filter excludes both kinds of label" */
  it("lists only the traces with neither kind of label", async () => {
    expect(await listed("NOT label:needs-review")).toEqual(["removed", "plain"]);
  });

  /** @scenario "The Label facet lists platform labels beside SDK labels" */
  it("counts the label once per trace across both kinds", async () => {
    const result = await repo.findCategoricalFacetRaw({
      authorization: ownProof({ projectId: tenantId }),
      query: LABEL_FACET.queryBuilder({ timeRange, limit: 10, offset: 0 }),
    });

    expect(result.values).toEqual([{ value: "needs-review", count: 2 }]);
  });
});

describe.skipIf(!configured)("the Label facet across projects", () => {
  const tenants = [`test-label-facet-a-${nanoid()}`, `test-label-facet-b-${nanoid()}`];

  beforeAll(async () => {
    await ch.insert({
      table: "trace_summaries",
      values: tenants.map((tenantId) => traceRow({ tenantId, traceId: "shared", offset: 0 })),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
    const service = TraceLabelService.create({
      retention,
      labels: ClickHouseTraceLabelRepository.create(traceQueryClientFor(ch)),
      now: () => base,
    });
    for (const projectId of tenants) {
      await service.setTraceLabels({
        projectId,
        traceId: "shared",
        source: "trigger_1",
        add: ["needs-review"],
      });
    }
  }, 120_000);

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["trace_summaries", "trace_labels"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId IN {tenants:Array(String)}`,
        query_params: { tenants },
      });
    }
  });

  /** @scenario "The Label facet counts the same trace id in two projects twice" */
  it("counts one trace per project when both share a trace id", async () => {
    const repo = TraceListClickHouseRepository.create({ clickhouse: authorizedClickHouseFor(ch) });
    const result = await repo.findCategoricalFacetRaw({
      authorization: aggregateProof({
        projectId: tenants[0]!,
        members: [{ projectId: tenants[1]!, from: 0 }],
      }),
      query: LABEL_FACET.queryBuilder({ timeRange, limit: 10, offset: 0 }),
    });

    expect(result.values).toEqual([{ value: "needs-review", count: 2 }]);
  });
});

describe.skipIf(!configured)("erasing a labelled trace", () => {
  /** @scenario "The erasure job removes a trace's platform labels" */
  it("leaves no platform label row of the erased trace", async () => {
    const tenantId = `test-label-erasure-${nanoid()}`;
    const client = traceQueryClientFor(ch);
    const service = TraceLabelService.create({
      retention,
      labels: ClickHouseTraceLabelRepository.create(client),
      now: () => base,
    });
    const erased = { projectId: tenantId, traceId: "erased" };
    const kept = { projectId: tenantId, traceId: "kept" };
    for (const trace of [erased, kept]) {
      await service.setTraceLabels({ ...trace, source: "trigger_1", add: ["needs-review"] });
    }

    await ClickHouseTraceErasureStorageRepository.create(client).eraseTraces({
      tenantId,
      traceIds: ["erased"],
    });

    expect(await service.findTraceLabels(erased)).toEqual([]);
    expect(await service.findTraceLabels(kept)).toEqual([
      { label: "needs-review", source: "trigger_1" },
    ]);
  });
});

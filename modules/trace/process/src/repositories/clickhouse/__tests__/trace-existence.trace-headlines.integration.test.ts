/** @see modules/trace/specs/trace-headlines.feature */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseTraceExistenceRepository } from "../trace-existence.repository.ts";
import { traceResolverFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const tenantId = `test-theadline-${nanoid()}`;
const renamedTraceId = `trace-${nanoid()}`;
const namelessTraceId = `trace-${nanoid()}`;
const archivedTraceId = `trace-${nanoid()}`;
const unknownTraceId = `trace-${nanoid()}`;
const base = Date.now() - 60 * 60 * 1000;

const clickHouseConfigured = testClickHouseConfigured();

let ch: ClickHouseClient;
let repo: ClickHouseTraceExistenceRepository;

function makeRow({
  traceId,
  updatedAtMs,
  name,
  durationMs,
}: {
  traceId: string;
  updatedAtMs: number;
  name: string;
  durationMs: number;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: {},
    OccurredAt: new Date(base),
    CreatedAt: new Date(base),
    UpdatedAt: new Date(updatedAtMs),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: "input",
    ComputedOutput: "output",
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: durationMs,
    TokensPerSecond: null,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    ErrorMessage: null,
    Models: [],
    TotalCost: null,
    TokensEstimated: false,
    TotalPromptTokenCount: null,
    TotalCompletionTokenCount: null,
    OutputFromRootSpan: false,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: false,
    TraceName: name,
    RootSpanType: "",
    ContainsAi: false,
    ContainsPrompt: false,
    AnnotationIds: [],
    LastEventOccurredAt: new Date(base),
    TopicId: null,
    SubTopicId: null,
  };
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repo = ClickHouseTraceExistenceRepository.create({ resolveClient: traceResolverFor(ch) });

  await ch.insert({
    table: "trace_summaries",
    values: [
      makeRow({ traceId: renamedTraceId, updatedAtMs: base, name: "Draft", durationMs: 1_000 }),
      makeRow({
        traceId: renamedTraceId,
        updatedAtMs: base + 1_000,
        name: "Reschedule",
        durationMs: 192_000,
      }),
      makeRow({ traceId: namelessTraceId, updatedAtMs: base, name: "", durationMs: 840 }),
      makeRow({ traceId: archivedTraceId, updatedAtMs: base, name: "Archived", durationMs: 10 }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
  await ch.insert({
    table: "trace_removals",
    values: [
      {
        TenantId: tenantId,
        TraceId: archivedTraceId,
        State: "archived",
        UpdatedAt: new Date(base),
      },
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0 },
  });
}, 120_000);

afterAll(async () => {
  if (ch) {
    for (const table of ["trace_summaries", "trace_removals"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
      });
    }
    await ch.close();
  }
});

describe.skipIf(!clickHouseConfigured)(
  "ClickHouseTraceExistenceRepository.findTraceHeadlines (integration)",
  () => {
    describe("when one trace was renamed, one has no name, one was archived and one is unknown", () => {
      /** @scenario "Trace answers each named trace's latest name and duration" */
      it("answers the latest name and duration of the visible traces only", async () => {
        const headlines = await repo.findTraceHeadlines({
          projectId: tenantId,
          traceIds: [renamedTraceId, namelessTraceId, archivedTraceId, unknownTraceId],
        });

        expect(headlines.toSorted((a, b) => a.durationMs! - b.durationMs!)).toEqual([
          { traceId: namelessTraceId, name: null, durationMs: 840 },
          { traceId: renamedTraceId, name: "Reschedule", durationMs: 192_000 },
        ]);
      });
    });
  },
);

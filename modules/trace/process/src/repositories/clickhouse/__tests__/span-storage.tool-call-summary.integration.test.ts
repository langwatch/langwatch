/**
 * The light span summary marks the spans the span detail treats as tool calls, whichever
 * attribute says so. @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { SpanStorageClickHouseRepository } from "../span-storage.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const tenantId = `test-tool-call-summary-${nanoid()}`;
const traceId = `trace-${nanoid()}`;
const base = Date.now() - 60 * 60 * 1000;

const TOOL_CALL_KEYS = [
  "tool_use_id",
  "tool_call_id",
  "toolCallId",
  "toolUseId",
  "gen_ai.tool.call.id",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "ai.toolCall.name",
];
const ORDINARY_KEYS = ["gen_ai.request.model", "gen_ai.tool.callback"];

let ch: ClickHouseClient;
let repo: SpanStorageClickHouseRepository;

/** A span named after the one attribute it carries. */
function spanRow(key: string) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    SpanId: key,
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: new Date(base),
    EndTime: new Date(base + 50),
    DurationMs: 50,
    SpanName: "step",
    SpanKind: 1,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: { [key]: "value" },
    StatusCode: 1,
    StatusMessage: null,
    ScopeName: "test",
    ScopeVersion: null,
    "Events.Timestamp": [] as Date[],
    "Events.Name": [] as string[],
    "Events.Attributes": [] as Record<string, string>[],
    "Links.TraceId": [] as string[],
    "Links.SpanId": [] as string[],
    "Links.Attributes": [] as Record<string, string>[],
    DroppedAttributesCount: 0,
    DroppedEventsCount: 0,
    DroppedLinksCount: 0,
    CreatedAt: new Date(base),
    UpdatedAt: new Date(base),
  };
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repo = SpanStorageClickHouseRepository.create({
    resolveClient: async () => ch,
    clickhouse: authorizedClickHouseFor(ch),
  });
  await ch.insert({
    table: "stored_spans",
    values: [...TOOL_CALL_KEYS, ...ORDINARY_KEYS].map(spanRow),
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}, 120_000);

afterAll(async () => {
  if (ch) {
    await ch.exec({
      query: "ALTER TABLE stored_spans DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId },
    });
  }
});

describe.skipIf(!clickHouseConfigured)(
  "SpanStorageClickHouseRepository.findSpanSummaryByTraceId",
  () => {
    describe("given spans that each carry one attribute", () => {
      /** @scenario "The span summary and the span detail agree on which spans are tool calls" */
      it("marks the ones tied to a tool call and no other", async () => {
        const rows = await repo.findSpanSummaryByTraceId({
          authorization: ownProof({ projectId: tenantId }),
          traceId,
          occurredAtMs: base,
        });
        const marked = rows.filter((row) => row.carriesToolCall).map((row) => row.spanId);

        expect(rows).toHaveLength(TOOL_CALL_KEYS.length + ORDINARY_KEYS.length);
        expect(marked.toSorted()).toEqual(TOOL_CALL_KEYS.toSorted());
      });
    });
  },
);

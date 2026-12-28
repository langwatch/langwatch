/**
 * The span read an online evaluation's match plan makes on one trace, on the production
 * `stored_spans` schema. See specs/trace-filter-match-spans.feature and ADR-239.
 */

import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { ClickHouseTraceSpanRepository } from "../trace-span.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();
const TENANT = `match-spans-${nanoid()}`;
const OTHER_TENANT = `match-spans-other-${nanoid()}`;
const TRACE = `trace-${nanoid()}`;
const SIBLING_TRACE = `trace-${nanoid()}`;
const FOREIGN_TRACE = `trace-${nanoid()}`;
const LARGE_TRACE = `trace-${nanoid()}`;
const LATE_TRACE = `trace-${nanoid()}`;
const LATE_ARRIVED_AT = Date.now() - 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** One row past the read's cap, `MAX_LIGHT_SPAN_READ_ROWS` in the repository. */
const LARGE_TRACE_SPANS = 10_001;

let ch: ClickHouseClient;
let repository: ClickHouseTraceSpanRepository;

function spanRow(input: {
  tenantId: string;
  traceId: string;
  spanId: string;
  name: string;
  type: string | null;
  statusCode: number;
  startTime: number;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: input.tenantId,
    TraceId: input.traceId,
    SpanId: input.spanId,
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: new Date(input.startTime),
    EndTime: new Date(input.startTime + 50),
    DurationMs: 50,
    SpanName: input.name,
    SpanKind: 1,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: input.type ? { "langwatch.span.type": input.type } : {},
    StatusCode: input.statusCode,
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
    CreatedAt: new Date(input.startTime),
    UpdatedAt: new Date(input.startTime),
  };
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repository = ClickHouseTraceSpanRepository.create({ clickhouse: authorizedClickHouseFor(ch) });
  const start = Date.now() - 10 * 60 * 1000;
  await ch.insert({
    table: "stored_spans",
    values: [
      spanRow({
        tenantId: TENANT,
        traceId: TRACE,
        spanId: "span-plan",
        name: "plan",
        type: "agent",
        statusCode: 1,
        startTime: start,
      }),
      spanRow({
        tenantId: TENANT,
        traceId: TRACE,
        spanId: "span-refund",
        name: "issue_refund",
        type: "tool",
        statusCode: 2,
        startTime: start + 100,
      }),
      spanRow({
        tenantId: TENANT,
        traceId: SIBLING_TRACE,
        spanId: "span-sibling",
        name: "sibling_only",
        type: "llm",
        statusCode: 1,
        startTime: start,
      }),
      spanRow({
        tenantId: OTHER_TENANT,
        traceId: FOREIGN_TRACE,
        spanId: "span-foreign",
        name: "foreign_only",
        type: null,
        statusCode: 0,
        startTime: start,
      }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
  await ch.insert({
    table: "stored_spans",
    values: [
      { name: "ask", hoursBefore: 71 },
      { name: "look_up", hoursBefore: 48 + 1 / 6 },
      { name: "answer", hoursBefore: 48 - 1 / 6 },
    ].map(({ name, hoursBefore }) => ({
      ...spanRow({
        tenantId: TENANT,
        traceId: LATE_TRACE,
        spanId: `span-${name}`,
        name,
        type: "tool",
        statusCode: 1,
        startTime: LATE_ARRIVED_AT - hoursBefore * HOUR_MS,
      }),
      "Events.Timestamp": [new Date(LATE_ARRIVED_AT - hoursBefore * HOUR_MS)],
      "Events.Name": [name],
      "Events.Attributes": [{}],
    })),
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
  await ch.insert({
    table: "stored_spans",
    values: Array.from({ length: LARGE_TRACE_SPANS }, (_, index) =>
      spanRow({
        tenantId: TENANT,
        traceId: LARGE_TRACE,
        spanId: `span-large-${index}`,
        name: `step-${index}`,
        type: null,
        statusCode: 1,
        startTime: start + index,
      }),
    ),
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
});

describe.skipIf(!clickHouseConfigured)(
  "ClickHouseTraceSpanRepository.findEvaluationMatchSpans",
  () => {
    /** @scenario "The span read returns names, types and statuses of one trace only" */
    it("returns each span of the one trace with its name, type and status", async () => {
      const spans = await repository.findEvaluationMatchSpans({
        authorization: ownProof({ projectId: TENANT }),
        traceId: TRACE,
      });

      expect(spans).toEqual({
        spans: [
          { name: "plan", statusCode: 1, attributes: { "langwatch.span.type": "agent" } },
          { name: "issue_refund", statusCode: 2, attributes: { "langwatch.span.type": "tool" } },
        ],
        complete: true,
      });
    });

    /** @scenario "The span read returns names, types and statuses of one trace only" */
    it("returns nothing of another project's trace", async () => {
      const spans = await repository.findEvaluationMatchSpans({
        authorization: ownProof({ projectId: TENANT }),
        traceId: FOREIGN_TRACE,
      });

      expect(spans).toEqual({ spans: [], complete: true });
    });

    /** @scenario "A late trace is judged on every span it has" */
    it("reads the spans and events of a trace that arrived three days after it started", async () => {
      const read = {
        authorization: ownProof({ projectId: TENANT }),
        traceId: LATE_TRACE,
        occurredAtMs: LATE_ARRIVED_AT,
      };

      const matched = await repository.findEvaluationMatchSpans(read);
      expect(matched.spans.map(({ name }) => name)).toEqual(["ask", "look_up", "answer"]);
      expect(await repository.findEvaluationSpans(read)).toHaveLength(3);
      expect(await repository.findEvaluationEvents(read)).toHaveLength(3);
    });

    /** @scenario "A span read past its row cap says it is not the whole trace" */
    it("says the read is not the whole trace when it hits its row cap", async () => {
      const read = await repository.findEvaluationMatchSpans({
        authorization: ownProof({ projectId: TENANT }),
        traceId: LARGE_TRACE,
      });

      expect(read.complete).toBe(false);
      expect(read.spans).toHaveLength(LARGE_TRACE_SPANS - 1);
    });
  },
);

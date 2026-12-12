/**
 * @vitest-environment node
 * @integration
 * A tool-rooted trace read from a real ClickHouse: the summary's RootSpanType reaches the
 * protections, so a viewer who cannot see tool calls gets the trace input and output hidden on
 * the span-less search and on the joined read with spans alike.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type {
  CategoryVisibility,
  GetAllTracesForProjectInput,
  Protections,
  Trace,
} from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { TraceCanonicalisationService } from "../../../../derivation/services/trace-canonicalisation.service.ts";
import type { LegacyTraceMappingService } from "../../../services/legacy-trace-mapping.service.ts";
import { TraceLegacyReadClickHouseRepository } from "../trace-legacy-read.repository.ts";
import { fencedOver, mappedLegacyRead } from "./support/legacy-trace-mapping.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const tenantId = `test-tool-rooted-${nanoid()}`;
const now = Date.now();
const hexId = () =>
  nanoid(32)
    .replace(/[^a-f0-9]/gi, "0")
    .toLowerCase()
    .padEnd(32, "0");

const toolRootedTraceId = hexId();
const TOOL_ARGUMENTS = '{"account":"ACCT-4471"}';
const TOOL_RESULT = "balance is 9120 euros";
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function protectionsWith(tools: CategoryVisibility): Protections {
  return {
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

function summaryRow() {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: toolRootedTraceId,
    Version: "v1",
    Attributes: {},
    OccurredAt: new Date(now),
    CreatedAt: new Date(now),
    UpdatedAt: new Date(now),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: JSON.stringify({ type: "text", value: TOOL_ARGUMENTS }),
    ComputedOutput: JSON.stringify({ type: "text", value: TOOL_RESULT }),
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: 25,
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
    OutputFromRootSpan: true,
    OutputSpanEndTimeMs: now + 25,
    BlockedByGuardrail: false,
    RootSpanType: "tool",
    TopicId: null,
    SubTopicId: null,
    HasAnnotation: null,
    AnnotationIds: [],
  };
}

function toolRootSpanRow() {
  const start = new Date(now);
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: toolRootedTraceId,
    SpanId: hexId().slice(0, 16),
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: start,
    EndTime: new Date(now + 25),
    DurationMs: 25,
    SpanName: "lookup",
    SpanKind: 1,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: {
      "langwatch.span.type": "tool",
      "langwatch.input": TOOL_ARGUMENTS,
      "langwatch.output": TOOL_RESULT,
    },
    StatusCode: 1,
    StatusMessage: null,
    ScopeName: "test",
    ScopeVersion: null,
    "Events.Timestamp": [],
    "Events.Name": [],
    "Events.Attributes": [],
    "Links.TraceId": [],
    "Links.SpanId": [],
    "Links.Attributes": [],
    DroppedAttributesCount: 0,
    DroppedEventsCount: 0,
    DroppedLinksCount: 0,
    CreatedAt: start,
    UpdatedAt: start,
  };
}

let ch: ClickHouseClient;
let service: LegacyTraceMappingService;
const authorization = ownProof({ projectId: tenantId });

async function insert(table: string, values: Record<string, unknown>[]) {
  await ch.insert({
    table,
    values,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}

async function searchWithoutSpans(protections: Protections): Promise<Trace | undefined> {
  const input = {
    projectId: tenantId,
    startDate: now - 60_000,
    endDate: now + 60_000,
    filters: {},
    pageSize: 10,
  } as GetAllTracesForProjectInput;
  const result = await service.listAllTracesForProject(input, protections, {
    includeSpans: false,
    ownRead: authorization,
  });
  return result.groups.flat().find((trace) => trace.trace_id === toolRootedTraceId);
}

async function readWithSpans(protections: Protections): Promise<Trace | undefined> {
  const [trace] = await service.findTracesWithSpans({
    authorization,
    projectId: tenantId,
    traceIds: [toolRootedTraceId],
    protections,
  });
  return trace;
}

describe.skipIf(!clickHouseConfigured)("a tool-rooted trace read from ClickHouse", () => {
  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    service = mappedLegacyRead({
      resolveClickHouseClient: async () => ch,
      traceCanonicalisation: TraceCanonicalisationService.create(),
    });
    await insert("stored_spans", [toolRootSpanRow()]);
    await insert("trace_summaries", [summaryRow()]);
  }, 60_000);

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["trace_summaries", "stored_spans"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
      });
    }
  });

  describe("given the joined read with spans", () => {
    /** @scenario "A trace whose root is a tool call hides its input and output" */
    it("carries the summary's root span type from the store", async () => {
      const repository = TraceLegacyReadClickHouseRepository.create({
        resolveClickHouseClient: async () => ch,
        clickhouse: fencedOver(async () => ch),
      });
      const [row] = await repository.findTracesWithSpans({
        authorization,
        projectId: tenantId,
        traceIds: [toolRootedTraceId],
        retentionDays: undefined,
      });

      expect(row?.summary.rootSpanType).toBe("tool");
    });
  });

  describe("given a viewer who cannot see tool calls", () => {
    /** @scenario "A trace search without spans hides a tool-rooted trace's input and output" */
    it("hides the input and output on a search without spans", async () => {
      const trace = await searchWithoutSpans(protectionsWith(hidden));

      expect(trace?.input).toEqual({ value: PLACEHOLDER });
      expect(trace?.output).toEqual({ value: PLACEHOLDER });
    });

    /** @scenario "A trace whose root is a tool call hides its input and output" */
    it("hides the input and output on the read with spans", async () => {
      const trace = await readWithSpans(protectionsWith(hidden));

      expect(trace?.input).toEqual({ value: PLACEHOLDER });
      expect(trace?.output).toEqual({ value: PLACEHOLDER });
      expect(JSON.stringify(trace)).not.toContain("ACCT-4471");
      expect(JSON.stringify(trace)).not.toContain(TOOL_RESULT);
    });
  });

  describe("given a viewer who can see tool calls", () => {
    it("shows the input and output on a search without spans", async () => {
      const trace = await searchWithoutSpans(protectionsWith(visible));

      expect(JSON.stringify(trace?.input)).toContain("ACCT-4471");
      expect(JSON.stringify(trace?.output)).toContain(TOOL_RESULT);
    });

    it("shows the input and output on the read with spans", async () => {
      const trace = await readWithSpans(protectionsWith(visible));

      expect(JSON.stringify(trace?.input)).toContain("ACCT-4471");
      expect(JSON.stringify(trace?.output)).toContain(TOOL_RESULT);
    });
  });
});

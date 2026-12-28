/**
 * @vitest-environment node
 * @integration
 * A conversation read from ClickHouse, whose images were moved to object storage, renders the
 * message text the `{{conversation}}` of an online evaluation reads.
 * Spec: specs/traces/trace-extraction-modules.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { authorizedClickHouseFor } from "../../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { TraceCanonicalisationService } from "../../../derivation/services/trace-canonicalisation.service.ts";
import { TraceLegacyReadClickHouseRepository } from "../../../legacy/repositories/clickhouse/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../../../legacy/services/legacy-trace-mapping.service.ts";
import { renderThreadConversation } from "../trace-thread-conversation.rules.ts";

const clickHouseConfigured = testClickHouseConfigured();

const tenantId = `test-extracted-media-${nanoid()}`;
const THREAD = `thread-extracted-${nanoid()}`;
const baseMs = Date.now() - 60 * 60 * 1000;
const fileRef = () => `/api/files/${tenantId}/storedobject_${nanoid()}`;

const hexId = () =>
  nanoid(32)
    .replace(/[^a-f0-9]/gi, "0")
    .toLowerCase()
    .padEnd(32, "0");

/** A user message whose image was moved to object storage, as extraction leaves it. */
const userWithImage = (text: string) => [
  {
    role: "user",
    content: [
      { type: "text", text },
      { type: "image_url", image_url: { url: fileRef() } },
    ],
  },
];
const assistant = (text: string) => [{ role: "assistant", content: text }];

const summaryTurn = { traceId: hexId(), occurredAtMs: baseMs };
const spanOnlyTurn = { traceId: hexId(), occurredAtMs: baseMs + 60_000 };

function summaryRow({
  traceId,
  occurredAtMs,
  input,
  output,
}: {
  traceId: string;
  occurredAtMs: number;
  input: string | null;
  output: string | null;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: { "gen_ai.conversation.id": THREAD },
    OccurredAt: new Date(occurredAtMs),
    CreatedAt: new Date(occurredAtMs),
    UpdatedAt: new Date(occurredAtMs),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: input,
    ComputedOutput: output,
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: 2_800,
    TokensPerSecond: null,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    ErrorMessage: null,
    Models: ["openai/gpt-6-luna"],
    TotalCost: 0.0008,
    TokensEstimated: false,
    TotalPromptTokenCount: 7_000,
    TotalCompletionTokenCount: 432,
    OutputFromRootSpan: false,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: false,
    TopicId: null,
    SubTopicId: null,
    HasAnnotation: null,
    AnnotationIds: [],
  };
}

function llmSpanRow({
  traceId,
  occurredAtMs,
  input,
  output,
}: {
  traceId: string;
  occurredAtMs: number;
  input: unknown;
  output: unknown;
}) {
  const start = new Date(occurredAtMs);
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    SpanId: nanoid(16),
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: start,
    EndTime: new Date(start.getTime() + 2_800),
    DurationMs: 2_800,
    SpanName: "chat openai/gpt-6-luna",
    SpanKind: 3,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: {
      "langwatch.span.type": "llm",
      "gen_ai.request.model": "openai/gpt-6-luna",
      "gen_ai.input.messages": JSON.stringify(input),
      "gen_ai.output.messages": JSON.stringify(output),
    },
    StatusCode: 1,
    StatusMessage: "",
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
let mapping: LegacyTraceMappingService;

async function insert(table: string, values: Record<string, unknown>[]) {
  await ch.insert({
    table,
    values,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}

describe.skipIf(!clickHouseConfigured)("a stored conversation whose media was extracted", () => {
  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    mapping = LegacyTraceMappingService.create({
      repository: TraceLegacyReadClickHouseRepository.create({
        clickhouse: authorizedClickHouseFor(ch),
      }),
      traceCanonicalisation: TraceCanonicalisationService.create(),
    });
    await insert("trace_summaries", [
      summaryRow({
        ...summaryTurn,
        input: JSON.stringify(userWithImage("Where is my order 4411?")),
        output: JSON.stringify(assistant("It ships tomorrow.")),
      }),
      summaryRow({ ...spanOnlyTurn, input: null, output: null }),
    ]);
    await insert("stored_spans", [
      llmSpanRow({
        ...summaryTurn,
        input: userWithImage("Where is my order 4411?"),
        output: assistant("It ships tomorrow."),
      }),
      llmSpanRow({
        ...spanOnlyTurn,
        input: userWithImage("Can I change the address on it?"),
        output: assistant("Yes, until it leaves the warehouse."),
      }),
    ]);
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

  /** @scenario "A stored thread whose turns had their media extracted renders the message text" */
  it("renders every turn's user message and reply in the transcript", async () => {
    const traces = await mapping.findTracesWithSpansByThreadIds({
      authorization: ownProof({ projectId: tenantId }),
      projectId: tenantId,
      threadIds: [THREAD],
      protections: { canSeeCapturedInput: true, canSeeCapturedOutput: true, canSeeCosts: true },
    });

    const { text: markdown } = renderThreadConversation({
      threadKey: THREAD,
      traces,
      view: "conversation",
    });

    expect(traces).toHaveLength(2);
    expect(markdown).toContain("Where is my order 4411?");
    expect(markdown).toContain("It ships tomorrow.");
    expect(markdown).toContain("Can I change the address on it?");
    expect(markdown).toContain("Yes, until it leaves the warehouse.");
  });
});

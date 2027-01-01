/**
 * @vitest-environment node
 * The stored span count against production schema: it reads attribute names, never their text.
 * @see modules/trace/specs/trace-ops-reads.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseTraceStoredContentRepository } from "../clickhouse.trace-stored-content.repository.ts";
import { traceQueryClientFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const HOUR_MS = 60 * 60 * 1000;
const tenantId = `test-stored-span-content-${nanoid()}`;
const otherTenantId = `${tenantId}-other`;
const since = Date.now() - 48 * HOUR_MS;
const changedAt = since + 24 * HOUR_MS;
const after = changedAt + HOUR_MS;

const places = [
  { spanName: "claude_code.interaction", eventName: null, keys: ["user_prompt"] },
  { spanName: "claude_code.tool", eventName: null, keys: ["file_path"] },
  { spanName: "claude_code.tool", eventName: "tool.output", keys: ["content"] },
];

let ch: ClickHouseClient | undefined;

function spanRow({
  name = "claude_code.interaction",
  attributes = {},
  output,
  at = after,
  tenant = tenantId,
}: {
  name?: string;
  attributes?: Record<string, string>;
  output?: Record<string, string>;
  at?: number;
  tenant?: string;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenant,
    TraceId: `trace-${nanoid()}`,
    SpanId: `span-${nanoid()}`,
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: new Date(at),
    EndTime: new Date(at + 50),
    DurationMs: 50,
    SpanName: name,
    SpanKind: 1,
    ServiceName: "claude-code",
    ResourceAttributes: {},
    SpanAttributes: attributes,
    StatusCode: 1,
    StatusMessage: null,
    ScopeName: "com.anthropic.claude_code",
    ScopeVersion: null,
    "Events.Timestamp": output ? [new Date(at)] : [],
    "Events.Name": output ? ["tool.output"] : [],
    "Events.Attributes": output ? [output] : [],
    "Links.TraceId": [] as string[],
    "Links.SpanId": [] as string[],
    "Links.Attributes": [] as Record<string, string>[],
    DroppedAttributesCount: 0,
    DroppedEventsCount: 0,
    DroppedLinksCount: 0,
    CreatedAt: new Date(at),
    UpdatedAt: new Date(at),
  };
}

const prompt = { user_prompt: "a made-up prompt" };
const resent = spanRow({ attributes: prompt });

const ROWS = [
  spanRow({ attributes: prompt, at: since + HOUR_MS }),
  resent,
  { ...resent, ProjectionId: "sent-again", UpdatedAt: new Date(after + 1000) },
  spanRow({ name: "claude_code.tool", output: { content: "a made-up file" } }),
  spanRow({ name: "claude_code.tool", output: { bytes: "14" }, attributes: prompt }),
  spanRow({ attributes: { "session.id": "s" } }),
  spanRow({ name: "chat", attributes: prompt }),
  spanRow({ attributes: prompt, at: since - HOUR_MS }),
  spanRow({ attributes: prompt, tenant: otherTenantId }),
];

describe.skipIf(!testClickHouseConfigured())("ClickHouseTraceStoredContentRepository", () => {
  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    await ch.insert({
      table: "stored_spans",
      values: ROWS,
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    await ch?.command({
      query: "ALTER TABLE stored_spans DELETE WHERE TenantId IN {tenantIds:Array(String)}",
      query_params: { tenantIds: [tenantId, otherTenantId] },
    });
  });

  /** @scenario Stored Claude Code spans are counted by the content fields they hold */
  it("counts one project's spans that hold a field looked for, from a day on", async () => {
    if (!ch) throw new Error("No ClickHouse endpoint was provisioned");
    const repository = ClickHouseTraceStoredContentRepository.create(traceQueryClientFor(ch));

    await expect(repository.countSpans({ tenantId, places, since, changedAt })).resolves.toEqual({
      records: 3,
      recordsSinceChange: 2,
      oldestAt: since + HOUR_MS,
    });
  });
});

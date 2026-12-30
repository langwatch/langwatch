/**
 * Tokens and cost grouped by model, for traces whose agent span reports the usage of its own
 * model calls: each trace counts one side whole, the reports only when they hold more tokens.
 * @see modules/trace/specs/agent-span-token-reports.feature
 * @integration
 * @vitest-environment node
 */

import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/migrated-clickhouse.harness.ts";
import { buildTimeseriesQuery } from "../clickhouse.aggregation-builder.mapper.ts";
import { resetParamCounter } from "../clickhouse.filter-translator.mapper.ts";
import { ownProjectReaderOver } from "./support/clickhouse-query-client.support.ts";

const TENANT_ID = `usage-reports-${nanoid(8)}`;
const SEEDED_TABLES = ["trace_summaries", "stored_spans"] as const;
const AT = "2026-09-10 12:00:00";
const START = new Date("2026-09-10T00:00:00.000Z");
const END = new Date("2026-09-11T00:00:00.000Z");
const PREVIOUS = new Date("2026-09-09T00:00:00.000Z");

interface SeedSpan {
  trace: string;
  span: string;
  model: string;
  prompt: number;
  cost: number;
  report: boolean;
}

/**
 * Agent only (40); AI SDK 7, agent and chat repeat 8; agent reports 1000 over a chat of 600;
 * two models, where the agent's price for the summed tokens is far above its calls' cost.
 */
const SPANS: SeedSpan[] = [
  { trace: "agent-only", span: "a1", model: "gpt-agent", prompt: 40, cost: 0.4, report: true },
  { trace: "ai-sdk-7", span: "b1", model: "gpt-5-mini", prompt: 8, cost: 0.08, report: true },
  { trace: "ai-sdk-7", span: "b2", model: "", prompt: 0, cost: 0, report: false },
  { trace: "ai-sdk-7", span: "b3", model: "gpt-5-mini", prompt: 8, cost: 0.08, report: false },
  { trace: "partial", span: "c1", model: "gpt-agent", prompt: 1000, cost: 1, report: true },
  { trace: "partial", span: "c2", model: "gpt-chat", prompt: 600, cost: 0.6, report: false },
  { trace: "two-models", span: "d1", model: "gpt-agent", prompt: 100, cost: 1.2, report: true },
  { trace: "two-models", span: "d2", model: "gpt-nano", prompt: 50, cost: 0.001, report: false },
  { trace: "two-models", span: "d3", model: "gpt-big", prompt: 50, cost: 0.06, report: false },
];

/** Each trace's folded total: the side with more tokens, its tokens and cost; ties count calls. */
const TRACES = [
  { trace: "agent-only", spans: 1, prompt: 40, cost: 0.4, models: ["gpt-agent"] },
  { trace: "ai-sdk-7", spans: 3, prompt: 8, cost: 0.08, models: ["gpt-5-mini"] },
  { trace: "partial", spans: 2, prompt: 1000, cost: 1, models: ["gpt-chat", "gpt-agent"] },
  { trace: "two-models", spans: 3, prompt: 100, cost: 0.061, models: ["gpt-big", "gpt-nano"] },
];

let client: ClickHouseClient;

async function seed(): Promise<void> {
  for (const s of SPANS) {
    const attributes: Record<string, string> = {
      "gen_ai.usage.input_tokens": String(s.prompt),
      ...(s.model ? { "gen_ai.response.model": s.model } : {}),
      ...(s.report ? { "langwatch.reserved.usage_report": "true" } : {}),
    };
    await client.command({
      query: `INSERT INTO stored_spans (ProjectionId, TenantId, TraceId, SpanId, StartTime, EndTime,
          DurationMs, SpanName, SpanKind, ServiceName, ResourceAttributes, SpanAttributes, StatusCode,
          ScopeName, CreatedAt, UpdatedAt, Cost)
        VALUES ('p', {tenant:String}, {trace:String}, {span:String}, toDateTime64('${AT}', 3),
          toDateTime64('${AT}', 3), 1000, 'op', 1, 'svc', map(), {attributes:Map(String, String)}, 1,
          'scope', now64(3), now64(3), {cost:Float64})`,
      query_params: { tenant: TENANT_ID, trace: s.trace, span: s.span, attributes, cost: s.cost },
    });
  }

  for (const t of TRACES) {
    await client.command({
      query: `INSERT INTO trace_summaries (ProjectionId, TenantId, TraceId, Version, Attributes,
          OccurredAt, CreatedAt, UpdatedAt, ComputedIOSchemaVersion, TotalDurationMs, SpanCount,
          ContainsErrorStatus, ContainsOKStatus, Models, TokensEstimated, TotalCost,
          TotalPromptTokenCount, TotalCompletionTokenCount)
        VALUES ('p', {tenant:String}, {trace:String}, 'v1', map(), toDateTime64('${AT}', 3),
          now64(3), now64(3), 'v1', 1000, {spans:UInt32}, 0, 1, {models:Array(String)}, 0,
          {cost:Float64}, {prompt:UInt64}, 0)`,
      query_params: {
        tenant: TENANT_ID,
        trace: t.trace,
        spans: t.spans,
        models: t.models,
        cost: t.cost,
        prompt: t.prompt,
      },
    });
  }
}

async function byModel(metric: "performance.prompt_tokens" | "performance.total_cost") {
  resetParamCounter();
  const { sql, params } = buildTimeseriesQuery({
    projectId: TENANT_ID,
    previousPeriodStartDate: PREVIOUS,
    startDate: START,
    endDate: END,
    timeScale: "full",
    series: [{ metric, aggregation: "sum" }],
    groupBy: "metadata.model",
  });
  const result = await ownProjectReaderOver({ client, projectId: TENANT_ID }).query<
    Record<string, unknown>
  >({
    query: sql,
    query_params: params,
    format: "JSONEachRow",
  });
  const rows = (await result.json()).filter((row) => row.period === "current");
  const valueKey = (row: Record<string, unknown>) =>
    Object.keys(row).find((key) => key.includes(metric.replace(".", "_"))) ?? "";
  return Object.fromEntries(
    rows.map((row) => [String(row.group_key), Math.round(Number(row[valueKey(row)]) * 1e6) / 1e6]),
  );
}

describe("given traces whose agent spans report their own model calls", () => {
  beforeAll(async () => {
    client = (await startMigratedClickHouse()).client;
    await seed();
  }, 300_000);

  afterAll(async () => {
    await deleteMigratedTenantRows({ client, tenantId: TENANT_ID, tables: SEEDED_TABLES });
  });

  describe("when prompt tokens are grouped by model", () => {
    /** @scenario "Cost by model takes the counted side's usage, each in its own model" */
    it("gives each bucket the counted side's tokens", async () => {
      expect(await byModel("performance.prompt_tokens")).toEqual({
        "gpt-agent": 40 + 1000,
        "gpt-5-mini": 8,
        // The partial trace counts its report, so its call's model keeps a named, empty bucket.
        "gpt-chat": 0,
        "gpt-nano": 50,
        "gpt-big": 50,
      });
    });
  });

  describe("when cost is grouped by model", () => {
    it("adds up to the traces' folded totals", async () => {
      const buckets = await byModel("performance.total_cost");
      const sum = Object.values(buckets).reduce((acc, value) => acc + value, 0);

      expect(buckets).toEqual({
        "gpt-agent": 1.4,
        "gpt-5-mini": 0.08,
        "gpt-chat": 0,
        "gpt-nano": 0.001,
        "gpt-big": 0.06,
      });
      expect(Math.round(sum * 1e6) / 1e6).toBe(0.4 + 0.08 + 1 + 0.061);
    });
  });
});

/**
 * Topic health's label count over trace_summaries: each conversation once, at its latest version.
 * @see modules/topic/specs/topic-health.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseTraceClusteringSampleRepository } from "../clickhouse.trace-clustering-sample.repository.ts";
import { traceResolverFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const run = nanoid();
const PROJECT = `topic-labels-${run}`;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A Wednesday noon, so the week starts on Monday the 2nd and the one before on the 26th. */
const WEDNESDAY = Date.parse("2026-11-04T12:00:00Z");
const MONDAY = Date.parse("2026-11-02T00:00:00Z");
const WINDOW = { windowStartMs: WEDNESDAY - 49 * DAY_MS, windowEndMs: WEDNESDAY + DAY_MS };

let ch: ClickHouseClient;
let repository: ClickHouseTraceClusteringSampleRepository;

function summaryRow({
  traceId,
  occurredAtMs,
  updatedAtMs = occurredAtMs,
  topicId,
  subtopicId = null,
}: {
  traceId: string;
  occurredAtMs: number;
  updatedAtMs?: number;
  topicId: string | null;
  subtopicId?: string | null;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: PROJECT,
    TraceId: traceId,
    Version: "v1",
    Attributes: {},
    OccurredAt: new Date(occurredAtMs),
    CreatedAt: new Date(occurredAtMs),
    UpdatedAt: new Date(updatedAtMs),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: null,
    ComputedOutput: null,
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: 100,
    TokensPerSecond: null,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    ErrorMessage: null,
    Models: [],
    TotalCost: 0,
    TokensEstimated: false,
    TotalPromptTokenCount: 0,
    TotalCompletionTokenCount: 0,
    OutputFromRootSpan: false,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: false,
    TraceName: traceId,
    RootSpanType: "",
    ContainsAi: true,
    ContainsPrompt: false,
    AnnotationIds: [],
    LastEventOccurredAt: new Date(occurredAtMs),
    TopicId: topicId,
    SubTopicId: subtopicId,
  };
}

async function insert(table: string, values: Record<string, unknown>[]): Promise<void> {
  await ch.insert({
    table,
    values,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repository = ClickHouseTraceClusteringSampleRepository.create({
    resolveClient: traceResolverFor(ch),
  });
  const thisWeek = WEDNESDAY;
  const lastWeek = WEDNESDAY - 7 * DAY_MS;
  await insert("trace_summaries", [
    summaryRow({ traceId: "resolved", occurredAtMs: thisWeek, topicId: "topic-a" }),
    summaryRow({
      traceId: "resolved-sub",
      occurredAtMs: thisWeek,
      topicId: "topic-a",
      subtopicId: "sub-a",
    }),
    summaryRow({ traceId: "dangling", occurredAtMs: thisWeek, topicId: "topic-gone" }),
    summaryRow({
      traceId: "dangling-sub",
      occurredAtMs: lastWeek,
      topicId: "topic-a",
      subtopicId: "sub-gone",
    }),
    summaryRow({ traceId: "marked", occurredAtMs: lastWeek, topicId: "", subtopicId: "" }),
    summaryRow({ traceId: "none", occurredAtMs: lastWeek, topicId: null }),
    summaryRow({ traceId: "healed", occurredAtMs: lastWeek, topicId: "topic-gone" }),
    summaryRow({
      traceId: "healed",
      occurredAtMs: lastWeek,
      updatedAtMs: lastWeek + 1_000,
      topicId: "topic-a",
    }),
    summaryRow({ traceId: "old", occurredAtMs: WEDNESDAY - 60 * DAY_MS, topicId: "topic-gone" }),
    summaryRow({ traceId: "removed", occurredAtMs: thisWeek, topicId: "topic-gone" }),
  ]);
  await insert("trace_removals", [
    {
      TenantId: PROJECT,
      TraceId: "removed",
      State: "archived",
      OccurredAt: new Date(thisWeek),
      RemovedAt: new Date(thisWeek + 1_000),
      RemovedByUserId: "user-ana",
      EraseAt: new Date(thisWeek + 90 * DAY_MS),
      RequestId: "",
      UpdatedAt: new Date(thisWeek + 1_000),
    },
  ]);
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  for (const table of ["trace_summaries", "trace_removals"]) {
    await ch.exec({
      query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId: PROJECT },
    });
  }
});

describe.skipIf(!clickHouseConfigured)("countLabelsByWeek()", () => {
  describe("given conversations with every kind of label", () => {
    /** @scenario "Trace counts conversation labels as resolved, dangling, empty or missing per week" */
    it("counts each once at its latest version, in its week, without old or removed ones", async () => {
      const weeks = await repository.countLabelsByWeek({
        tenantId: PROJECT,
        ...WINDOW,
        topicIds: ["topic-a"],
        subtopicIds: ["sub-a"],
      });

      expect(weeks).toEqual([
        { weekStartMs: MONDAY - 7 * DAY_MS, resolved: 1, dangling: 1, empty: 1, unlabelled: 1 },
        { weekStartMs: MONDAY, resolved: 2, dangling: 1, empty: 0, unlabelled: 0 },
      ]);
    });

    it("reads every label as dangling when the project stores no topic", async () => {
      const weeks = await repository.countLabelsByWeek({
        tenantId: PROJECT,
        ...WINDOW,
        topicIds: [],
        subtopicIds: [],
      });

      expect(weeks.reduce((sum, week) => sum + week.dangling, 0)).toBe(5);
      expect(weeks.reduce((sum, week) => sum + week.resolved, 0)).toBe(0);
    });
  });
});

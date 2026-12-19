/**
 * The topic move's backfill read over trace_summaries: assigned traces only, newest first, in
 * pages, at their latest version, with their conversation ids.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { TraceTopicLabelledTrace } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TraceTopicClusteringReadService } from "../../../features/topic/services/trace-topic-clustering-read.service.ts";
import { ClickHouseTraceClusteringSampleRepository } from "../clickhouse.trace-clustering-sample.repository.ts";
import { traceResolverFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const run = nanoid();
const PROJECT = `topic-assignments-${run}`;
const EMPTY_PROJECT = `topic-assignments-none-${run}`;
const REMOVED_PROJECT = `topic-assignments-removed-${run}`;
const CLEARED_PROJECT = `topic-assignments-cleared-${run}`;
const FUTURE_PROJECT = `topic-assignments-future-${run}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-19T12:00:00Z");
const WINDOW = { occurredSinceMs: NOW - 30 * DAY_MS, occurredBeforeMs: NOW };

let ch: ClickHouseClient;
let service: TraceTopicClusteringReadService;

function summaryRow({
  tenantId = PROJECT,
  traceId,
  occurredAtMs,
  updatedAtMs = occurredAtMs,
  topicId,
  subtopicId = null,
  conversationId,
}: {
  tenantId?: string;
  traceId: string;
  occurredAtMs: number;
  updatedAtMs?: number;
  topicId: string | null;
  subtopicId?: string | null;
  conversationId?: string;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: conversationId ? { "gen_ai.conversation.id": conversationId } : {},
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

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  service = TraceTopicClusteringReadService.create({
    repository: ClickHouseTraceClusteringSampleRepository.create({
      resolveClient: traceResolverFor(ch),
    }),
    now: () => NOW,
  });
  await ch.insert({
    table: "trace_summaries",
    values: [
      summaryRow({ traceId: "t1", occurredAtMs: NOW - DAY_MS, topicId: "topic-a" }),
      summaryRow({
        traceId: "t2",
        occurredAtMs: NOW - 2 * DAY_MS,
        topicId: "topic-b",
        subtopicId: "sub-b",
        conversationId: "conv-1",
      }),
      summaryRow({ traceId: "t3", occurredAtMs: NOW - 3 * DAY_MS, topicId: null }),
      summaryRow({ traceId: "t4", occurredAtMs: NOW - 4 * DAY_MS, topicId: null }),
      summaryRow({
        traceId: "t4",
        occurredAtMs: NOW - 4 * DAY_MS,
        updatedAtMs: NOW - 4 * DAY_MS + 1_000,
        topicId: "topic-a",
        conversationId: "conv-2",
      }),
      summaryRow({ traceId: "t5", occurredAtMs: NOW - 5 * DAY_MS, topicId: "topic-b" }),
      summaryRow({ traceId: "old", occurredAtMs: NOW - 40 * DAY_MS, topicId: "topic-a" }),
      ...["c1", "c2", "c3"].map((traceId, index) =>
        summaryRow({
          tenantId: CLEARED_PROJECT,
          traceId,
          occurredAtMs: NOW - (index + 1) * DAY_MS,
          topicId: "topic-a",
        }),
      ),
      summaryRow({
        tenantId: CLEARED_PROJECT,
        traceId: "c1",
        occurredAtMs: NOW - DAY_MS,
        updatedAtMs: NOW - DAY_MS + 1_000,
        topicId: null,
      }),
      summaryRow({ tenantId: EMPTY_PROJECT, traceId: "n1", occurredAtMs: NOW, topicId: null }),
      summaryRow({ tenantId: REMOVED_PROJECT, traceId: "kept", occurredAtMs: NOW, topicId: null }),
      summaryRow({
        tenantId: FUTURE_PROJECT,
        traceId: "skewed",
        occurredAtMs: NOW + DAY_MS,
        topicId: null,
        conversationId: "conv-skewed",
      }),
      summaryRow({
        tenantId: REMOVED_PROJECT,
        traceId: "archived",
        occurredAtMs: NOW - DAY_MS,
        topicId: null,
        conversationId: "conv-gone",
      }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
  await ch.insert({
    table: "trace_removals",
    values: [
      {
        TenantId: REMOVED_PROJECT,
        TraceId: "archived",
        State: "archived",
        OccurredAt: new Date(NOW - DAY_MS),
        RemovedAt: new Date(NOW - DAY_MS + 1_000),
        RemovedByUserId: "user-ana",
        EraseAt: new Date(NOW + 90 * DAY_MS),
        RequestId: "",
        UpdatedAt: new Date(NOW - DAY_MS + 1_000),
      },
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  for (const tenantId of [
    PROJECT,
    EMPTY_PROJECT,
    REMOVED_PROJECT,
    CLEARED_PROJECT,
    FUTURE_PROJECT,
  ]) {
    for (const table of ["trace_summaries", "trace_removals"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
      });
    }
  }
});

describe.skipIf(!clickHouseConfigured)("readAssignmentPage()", () => {
  /** @scenario "The assigned traces of a window are read in pages, newest first" */
  it("reads each assigned trace once, newest first, two at a time", async () => {
    const pages: TraceTopicLabelledTrace[][] = [];
    let after: [number, string] | undefined;
    for (let guard = 0; guard < 5; guard++) {
      const page = await service.readAssignmentPage({
        projectId: PROJECT,
        ...WINDOW,
        ...(after ? { after } : {}),
        limit: 2,
      });
      if (page.assignments.length > 0) pages.push(page.assignments);
      if (!page.next) break;
      after = page.next;
    }

    expect(pages).toEqual([
      [
        {
          traceId: "t1",
          topicId: "topic-a",
          subtopicId: null,
          conversationId: null,
          occurredAtMs: NOW - DAY_MS,
        },
        {
          traceId: "t2",
          topicId: "topic-b",
          subtopicId: "sub-b",
          conversationId: "conv-1",
          occurredAtMs: NOW - 2 * DAY_MS,
        },
      ],
      [
        {
          traceId: "t4",
          topicId: "topic-a",
          subtopicId: null,
          conversationId: "conv-2",
          occurredAtMs: NOW - 4 * DAY_MS,
        },
        {
          traceId: "t5",
          topicId: "topic-b",
          subtopicId: null,
          conversationId: null,
          occurredAtMs: NOW - 5 * DAY_MS,
        },
      ],
    ]);
  });

  it("pages past a trace whose newest version cleared its topic", async () => {
    const page = await service.readAssignmentPage({
      projectId: CLEARED_PROJECT,
      ...WINDOW,
      limit: 2,
    });

    expect(page.assignments.map((trace) => trace.traceId)).toEqual(["c2", "c3"]);
  });

  it("tells a project with conversation ids from one without", async () => {
    await expect(
      service.readConversationPresence({
        projectId: PROJECT,
        ...WINDOW,
      }),
    ).resolves.toEqual({ hasConversations: true });
    await expect(
      service.readConversationPresence({
        projectId: EMPTY_PROJECT,
        ...WINDOW,
      }),
    ).resolves.toEqual({ hasConversations: false });
  });

  it("reads no conversations when only a trace dated after the check carried one", async () => {
    await expect(
      service.readConversationPresence({ projectId: FUTURE_PROJECT, ...WINDOW }),
    ).resolves.toEqual({ hasConversations: false });
  });

  /** @scenario "Conversation presence leaves out removed traces" */
  it("reads no conversations when only an archived trace carried one", async () => {
    await expect(
      service.readConversationPresence({
        projectId: REMOVED_PROJECT,
        ...WINDOW,
      }),
    ).resolves.toEqual({ hasConversations: false });
  });
});

/**
 * @vitest-environment node
 * @integration
 * Round-trips trace_analytics (migrations 00039+00056) via real SQL: the DDL/column contract.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TraceAnalyticsRow } from "#eventing/trace-derived.projection";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { TraceAnalyticsClickHouseRepository } from "../trace-metrics-analytics.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

let ch: ClickHouseClient;
let repo: TraceAnalyticsClickHouseRepository;

const tag = nanoid();
const tenantId = `${tag}-project`;
const baseMs = Date.now();
const window = { fromMs: baseMs - 60_000, toMs: baseMs + 60_000 };

function traceRow(over: Partial<TraceAnalyticsRow> = {}): TraceAnalyticsRow {
  return {
    tenantId,
    traceId: `${tag}-t`,
    version: "2026-06-20",
    hasSignal: true,
    occurredAtMs: baseMs,
    createdAtMs: baseMs,
    updatedAtMs: baseMs,
    traceName: "My Trace",
    topicId: "topic-1",
    subTopicId: "sub-1",
    userId: "user-9",
    conversationId: "conv-9",
    customerId: "cust-9",
    origin: "playground",
    models: ["gpt-5-mini", "claude-fable-5"],
    labels: ["alpha", "beta"],
    totalCost: 0.42,
    nonBilledCost: 0.1,
    unpricedSpanCount: 2,
    unpricedModels: ["my-finetune-v2"],
    totalDurationMs: 4200,
    timeToFirstTokenMs: 350,
    tokensPerSecond: 42,
    promptTokens: 120,
    completionTokens: 60,
    // CacheReadTokens is Nullable(UInt32) — keep the fixture inside its range.
    cacheReadTokens: 900_000_000,
    cacheWriteTokens: 10,
    reasoningTokens: 5,
    hasError: true,
    hasAnnotation: true,
    attributes: {
      "langwatch.reserved.cache_read_tokens": "900000000",
      "metadata.team": "platform",
    },
    // Read-back state (migration 00056).
    spanCount: 7,
    annotationIds: [`${tag}-ann-a`, `${tag}-ann-b`],
    rootSpanStartTimeMs: baseMs - 5,
    traceNameFromFallback: false,
    rootMetadataFromFallback: false,
    traceNameUserOverridden: true,
    lastEventOccurredAt: baseMs + 50,
    // Span timing baseline (migration 00061), deliberately EARLIER than the
    // anchor in OccurredAt: a late earlier-starting span moved the baseline
    // while the anchor stayed frozen. The two must not swap in the round-trip.
    earliestSpanStartMs: baseMs - 250,
    ...over,
  };
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repo = TraceAnalyticsClickHouseRepository.create({
    resolveClient: async () => ch,
    clickhouse: authorizedClickHouseFor(ch),
  });
}, 60_000);

afterAll(async () => {
  if (ch) {
    await ch.exec({
      query: `ALTER TABLE trace_analytics DELETE WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
    });
    await ch.close();
  }
});

describe.skipIf(!clickHouseConfigured)(
  "trace_analytics round-trip (migrations 00039 + 00056 + 00061)",
  () => {
    describe("given a fully populated slim row", () => {
      it("reads back every read-back column so the fold recovers its state", async () => {
        const row = traceRow({ traceId: `${tag}-rt` });
        // Both write paths carry `wait_for_async_insert: 1`, so the row is
        // durably queryable once this resolves — the wait is a correctness
        // requirement for the next delivery's read-back, not a batch-only
        // nicety. The batch path is used here only because it is the store's.
        await repo.upsertBatch([{ row, retentionDays: 30 }]);

        const read = await repo.findByTraceId({
          authorization: ownProof({ projectId: tenantId }),
          traceId: `${tag}-rt`,
          window,
        });

        expect(read).not.toBeNull();
        // Analytics columns.
        expect(read!.row.traceName).toBe("My Trace");
        expect(read!.row.models).toEqual(["gpt-5-mini", "claude-fable-5"]);
        expect(read!.row.labels).toEqual(["alpha", "beta"]);
        expect(read!.row.topicId).toBe("topic-1");
        expect(read!.row.cacheReadTokens).toBe(900_000_000);
        expect(read!.row.attributes["metadata.team"]).toBe("platform");
        // Read-back columns (00056) — exact integer / array / bool round-trip.
        expect(read!.row.spanCount).toBe(7);
        expect(read!.row.annotationIds).toEqual([`${tag}-ann-a`, `${tag}-ann-b`]);
        expect(read!.row.rootSpanStartTimeMs).toBe(baseMs - 5);
        expect(read!.row.traceNameUserOverridden).toBe(true);
        expect(read!.row.traceNameFromFallback).toBe(false);
        expect(read!.row.rootMetadataFromFallback).toBe(false);
        expect(read!.row.lastEventOccurredAt).toBe(baseMs + 50);
        // Span timing baseline (00061) — its own column, exact as a UInt64, and
        // NOT confused with the anchor the partition column carries.
        expect(read!.row.earliestSpanStartMs).toBe(baseMs - 250);
        // Partition/timestamp column is populated (DateTime64 exactness is
        // machine-timezone dependent, so only assert it is present + sane).
        expect(read!.row.occurredAtMs).toBeGreaterThan(0);
      });
    });

    describe("given the same trace written twice", () => {
      it("dedups to the latest version (ReplacingMergeTree, no FINAL)", async () => {
        const row = traceRow({ traceId: `${tag}-dedup`, totalCost: 1 });
        await repo.upsertBatch([{ row, retentionDays: 30 }]);
        // A higher updatedAtMs makes the second write the RMT-latest version
        // (the repo stamps UpdatedAt from row.updatedAtMs, not now()).
        await repo.upsertBatch([
          {
            row: {
              ...row,
              totalCost: 2,
              spanCount: 9,
              updatedAtMs: baseMs + 1000,
            },
            retentionDays: 30,
          },
        ]);

        const read = await repo.findByTraceId({
          authorization: ownProof({ projectId: tenantId }),
          traceId: `${tag}-dedup`,
          window,
        });

        expect(read!.row.totalCost).toBeCloseTo(2);
        expect(read!.row.spanCount).toBe(9);
      });
    });

    describe("given a row written with an applied-event-id watermark", () => {
      it("reads the watermark back next to the row (ADR-066)", async () => {
        const row = traceRow({ traceId: `${tag}-applied` });
        await repo.upsertBatch([{ row, retentionDays: 30, appliedEventIds: ["ev-1", "ev-2"] }]);

        const read = await repo.findByTraceId({
          authorization: ownProof({ projectId: tenantId }),
          traceId: `${tag}-applied`,
          window,
        });

        expect(read!.appliedEventIds).toEqual(["ev-1", "ev-2"]);
      });
    });

    describe("given a trace carrying the metadata keys the stock widgets read", () => {
      /** @scenario "The fold's real insert lets the database compute the metadata columns" */
      it("inserts without ILLEGAL_COLUMN; the 9 read back computed, the 3 plain as written", async () => {
        const traceId = `${tag}-metadata`;
        const row = traceRow({
          traceId,
          attributes: {
            "metadata.output_action": "approve",
            "metadata.outcome": "resolved",
            "metadata.sent_to_review": "true",
            "metadata.document_type": "invoice",
            "metadata.flow": "intake",
            "metadata.language": "en",
            "metadata.segment": "smb",
            "metadata.team": "platform",
            "metadata.topic": "billing",
            "metadata.outcome_reason": "policy",
            "metadata.prompt_version": "v7",
            "metadata.env": "staging",
          },
        });

        await repo.upsertBatch([{ row, retentionDays: 30 }]);

        const result = await ch.query({
          query: `SELECT MetadataOutputAction, MetadataOutcome, MetadataSentToReview,
                    MetadataDocumentType, MetadataFlow, MetadataLanguage, MetadataSegment,
                    MetadataTeam, MetadataTopic, MetadataOutcomeReason, MetadataPromptVersion,
                    MetadataEnvironment
                  FROM trace_analytics
                  WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}`,
          query_params: { tenantId, traceId },
          format: "JSONEachRow",
        });
        const rows = await result.json<Record<string, string>>();

        expect(rows).toEqual([
          {
            MetadataOutputAction: "approve",
            MetadataOutcome: "resolved",
            MetadataSentToReview: "true",
            MetadataDocumentType: "invoice",
            MetadataFlow: "intake",
            MetadataLanguage: "en",
            MetadataSegment: "smb",
            MetadataTeam: "platform",
            MetadataTopic: "billing",
            MetadataOutcomeReason: "policy",
            MetadataPromptVersion: "v7",
            MetadataEnvironment: "staging",
          },
        ]);
      });
    });

    describe("given a pre-migration row that omits the 00056 columns", () => {
      it("decodes with documented defaults instead of refolding", async () => {
        const traceId = `${tag}-legacy`;
        // A row written before migration 00056 emits a JSONEachRow body with none
        // of the read-back columns, so ClickHouse supplies each column default.
        await ch.insert({
          table: "trace_analytics",
          values: [
            {
              TenantId: tenantId,
              TraceId: traceId,
              Version: "2026-06-20",
              OccurredAt: new Date(baseMs),
              TraceName: "Legacy Trace",
            },
          ],
          format: "JSONEachRow",
        });

        const read = await repo.findByTraceId({
          authorization: ownProof({ projectId: tenantId }),
          traceId,
          window,
        });

        expect(read).not.toBeNull();
        expect(read!.row.traceName).toBe("Legacy Trace");
        // The absent 00056 columns come back as their defaults — never a refold.
        expect(read!.row.spanCount).toBe(0);
        expect(read!.row.annotationIds).toEqual([]);
        expect(read!.row.rootSpanStartTimeMs).toBe(0);
        expect(read!.row.traceNameFromFallback).toBe(false);
        expect(read!.row.lastEventOccurredAt).toBe(0);
        // Same for the 00061 column: the DEFAULT is what a row written before it
        // means, and reading it must not throw the way an Array without a DEFAULT
        // did in the 2026-07-28 incident (migration 00057).
        expect(read!.row.earliestSpanStartMs).toBe(0);
        expect(read!.appliedEventIds).toEqual([]);
      });
    });

    describe("given a trace with a tool call, an ended conversation and an online evaluation's label", () => {
      /** @scenario "The columns land on both trace tables and LangWatchQL filters on them" */
      it("stores the three columns and a filter on them finds the trace", async () => {
        const traceId = `${tag}-online-evaluation`;
        const outcome = {
          evaluatorName: "Task resolved",
          isGuardrail: false,
          status: "processed" as const,
          passed: false,
          label: "unresolved",
          evaluationOccurredAt: baseMs,
          sourceEventId: `${tag}-outcome`,
          onlineEvaluationSlug: "task-resolved",
        };
        const row = traceRow({
          traceId,
          toolNames: ["get_order", "issue_refund"],
          conversationEnded: true,
          evaluationOutcomes: { [`${tag}-evaluation`]: outcome },
        });
        await repo.upsertBatch([{ row, retentionDays: 30 }]);

        const result = await ch.query({
          query: `SELECT TraceId, ToolNames, ConversationEnded, Evaluations FROM trace_analytics
            WHERE TenantId = {tenantId:String} AND has(ToolNames, 'issue_refund')
              AND ConversationEnded AND Evaluations['task-resolved'] = 'unresolved'`,
          query_params: { tenantId },
          format: "JSONEachRow",
        });
        const rows = await result.json<{ TraceId: string; ToolNames: string[] }>();
        const read = await repo.findByTraceId({
          authorization: ownProof({ projectId: tenantId }),
          traceId,
          window,
        });

        expect(rows.map((found) => found.TraceId)).toEqual([traceId]);
        expect(rows[0]?.ToolNames).toEqual(["get_order", "issue_refund"]);
        expect(read!.row.toolNames).toEqual(["get_order", "issue_refund"]);
        expect(read!.row.conversationEnded).toBe(true);
      });
    });
  },
);

/**
 * Whether a project's topics are in use, read from real trace_summaries rows: the read the topic
 * move and its clean-up decide on.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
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
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-19T12:00:00Z");
const WINDOW = { occurredSinceMs: NOW - 30 * DAY_MS, occurredBeforeMs: NOW };
const NO_TOPICS = { hasTraces: true, hasTopics: false };
const IN_USE = { hasTraces: true, hasTopics: true };
/** More than the read checks before it falls back to the full one. */
const MANY = 150;

const run = nanoid();
const project = (name: string) => `topic-presence-${name}-${run}`;

type Version = { traceId: string; ageDays: number; topicId: string | null; version?: number };

/** Each project's stored rows; the same trace twice is a later version of it. */
const PROJECTS: Record<string, Version[]> = {
  recent: [
    { traceId: "plain", ageDays: 1, topicId: null },
    { traceId: "labelled", ageDays: 29, topicId: null },
    { traceId: "labelled", ageDays: 29, topicId: "topic-a", version: 1 },
  ],
  older: [
    { traceId: "plain", ageDays: 1, topicId: null },
    { traceId: "labelled", ageDays: 31, topicId: "topic-a" },
  ],
  unlabelled: [
    { traceId: "null", ageDays: 1, topicId: null },
    { traceId: "empty", ageDays: 2, topicId: "" },
  ],
  cleared: [
    { traceId: "one", ageDays: 1, topicId: "topic-a" },
    { traceId: "one", ageDays: 1, topicId: null, version: 1 },
  ],
  archived: [{ traceId: "gone", ageDays: 1, topicId: "topic-a" }],
  "all-cleared": clearedTraces(),
  "one-of-many": [...clearedTraces(), { traceId: "kept", ageDays: 3, topicId: "topic-a" }],
};

function clearedTraces(): Version[] {
  return Array.from({ length: MANY }, (_, index) => `many-${index}`).flatMap((traceId) => [
    { traceId, ageDays: 2, topicId: "topic-a" },
    { traceId, ageDays: 2, topicId: null, version: 1 },
  ]);
}

let ch: ClickHouseClient;
let service: TraceTopicClusteringReadService;

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  service = TraceTopicClusteringReadService.create({
    repository: ClickHouseTraceClusteringSampleRepository.create({
      resolveClient: traceResolverFor(ch),
    }),
    now: () => NOW,
  });
  const rows = Object.entries(PROJECTS).flatMap(([name, versions]) =>
    versions.map(({ traceId, ageDays, topicId, version = 0 }) => {
      const occurredAt = NOW - ageDays * DAY_MS;
      return {
        ProjectionId: nanoid(),
        TenantId: project(name),
        TraceId: traceId,
        Version: "v1",
        OccurredAt: new Date(occurredAt),
        CreatedAt: new Date(occurredAt),
        UpdatedAt: new Date(occurredAt + version * 1_000),
        TopicId: topicId,
        _version: version,
      };
    }),
  );
  // One insert per version, since a single one already keeps only the latest row of a trace.
  for (const version of [0, 1]) {
    await ch.insert({
      table: "trace_summaries",
      values: rows
        .filter(({ _version }) => _version === version)
        .map(({ _version, ...row }) => row),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
  }
  await ch.insert({
    table: "trace_removals",
    values: [
      {
        TenantId: project("archived"),
        TraceId: "gone",
        State: "archived",
        OccurredAt: new Date(NOW - DAY_MS),
        RemovedAt: new Date(NOW),
        RemovedByUserId: "user-ana",
        EraseAt: new Date(NOW + 90 * DAY_MS),
        RequestId: "",
        UpdatedAt: new Date(NOW),
      },
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  for (const name of Object.keys(PROJECTS)) {
    for (const table of ["trace_summaries", "trace_removals"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId: project(name) },
      });
    }
  }
});

describe.skipIf(!clickHouseConfigured)("readTopicPresence()", () => {
  /** @scenario "Whether a project's topics are in use is read from its traces at their latest version" */
  it.each([
    ["recent", IN_USE],
    ["older", NO_TOPICS],
    ["unlabelled", NO_TOPICS],
    ["cleared", NO_TOPICS],
    ["none", { hasTraces: false, hasTopics: false }],
    ["archived", { hasTraces: false, hasTopics: false }],
    ["all-cleared", NO_TOPICS],
    ["one-of-many", IN_USE],
  ])("reads the last 30 days of the project %s", async (name, expected) => {
    await expect(
      service.readTopicPresence({ projectId: project(name), ...WINDOW }),
    ).resolves.toEqual(expected);
  });

  it("reads the traces from before a moment without an earlier end", async () => {
    const before = { occurredSinceMs: 0, occurredBeforeMs: NOW - 30 * DAY_MS };

    await expect(
      service.readTopicPresence({ projectId: project("older"), ...before }),
    ).resolves.toEqual(IN_USE);
    await expect(
      service.readTopicPresence({ projectId: project("recent"), ...before }),
    ).resolves.toEqual({ hasTraces: false, hasTopics: false });
  });
});

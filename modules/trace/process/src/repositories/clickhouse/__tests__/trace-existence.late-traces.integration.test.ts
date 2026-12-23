/** @vitest-environment node */

/**
 * How many traces reached a project too late for its online evaluations, counted from when their
 * spans were stored.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { checkTenantScope } from "@langwatch/clickhouse-client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ClickHouseTraceExistenceRepository } from "../trace-existence.repository.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const now = Date.now();
const WEEK_AGO = now - 7 * DAY_MS;

const clock = (ms: number): string => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

type StoredSpan = { startedAt: number; storedAt: number };

describe.skipIf(!testClickHouseConfigured())("late traces (real ClickHouse)", () => {
  let ch: ClickHouseClient;
  let repo: ClickHouseTraceExistenceRepository;
  let project: string;
  const projects: string[] = [];

  const insert = (table: string, values: Record<string, unknown>[]) =>
    ch.insert({
      table,
      values,
      format: "JSONEachRow",
      clickhouse_settings: {
        async_insert: 0,
        wait_for_async_insert: 0,
        date_time_input_format: "best_effort",
      },
    });

  /** One trace with its spans; its summary is written with the first unless rebuilt later. */
  async function store(input: {
    spans: [StoredSpan, ...StoredSpan[]];
    tenantId?: string;
    summaryAt?: number;
    anchoredAt?: number;
  }) {
    const TenantId = input.tenantId ?? project;
    const TraceId = `trace-${nanoid()}`;
    const [first] = input.spans;
    await insert("trace_summaries", [
      {
        ProjectionId: `proj-${nanoid()}`,
        TenantId,
        TraceId,
        Version: "v1",
        OccurredAt: clock(input.anchoredAt ?? first.startedAt),
        EarliestSpanStartMs: input.anchoredAt === undefined ? 0 : first.startedAt,
        CreatedAt: clock(input.summaryAt ?? first.storedAt),
        UpdatedAt: clock(input.summaryAt ?? first.storedAt),
        TotalDurationMs: 100,
        SpanCount: input.spans.length,
        ContainsErrorStatus: false,
        ContainsOKStatus: true,
        Models: [],
        TokensEstimated: false,
      },
    ]);
    await insert(
      "stored_spans",
      input.spans.map((span) => ({
        ProjectionId: `span-${nanoid()}`,
        TenantId,
        TraceId,
        SpanId: nanoid(16),
        Sampled: 1,
        StartTime: clock(span.startedAt),
        EndTime: clock(span.startedAt + 100),
        CreatedAt: clock(span.storedAt),
        DurationMs: 100,
        SpanName: "late",
        SpanKind: 1,
        ServiceName: "late",
      })),
    );
  }

  /** A trace stored `storedAgoMs` ago that started `lateMs` before that. */
  const spanOf = ({ storedAgoMs, lateMs }: { storedAgoMs: number; lateMs: number }) => ({
    startedAt: now - storedAgoMs - lateMs,
    storedAt: now - storedAgoMs,
  });

  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    // Production's client refuses a statement whose reads are not all bound to the tenant.
    const guarded = (tenantId: string) =>
      ({
        query: (request: Parameters<ClickHouseClient["query"]>[0]) => {
          const violation = checkTenantScope({
            sql: request.query,
            params: request.query_params,
            tenantId,
          });
          if (violation) throw new Error(`The tenant guard refuses it: ${violation.kind}`);
          return ch.query(request);
        },
      }) as unknown as ClickHouseClient;
    repo = ClickHouseTraceExistenceRepository.create({
      resolveClient: async (projectId) => guarded(projectId),
    });
  }, 120_000);

  beforeEach(() => {
    project = `late-traces-${nanoid(8)}`;
    projects.push(project);
  });

  afterAll(async () => {
    for (const table of ["trace_summaries", "stored_spans"]) {
      await ch?.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId IN ({projects:Array(String)})`,
        query_params: { projects },
      });
    }
  });

  /** @scenario "Traces that arrived more than three days after they started are counted once each" */
  it("counts a trace once, and only when its first span arrived too late", async () => {
    const other = `${project}-other`;
    projects.push(other);
    const fiveDaysLate = spanOf({ storedAgoMs: HOUR_MS, lateMs: 5 * DAY_MS });
    await store({ spans: [fiveDaysLate, { ...fiveDaysLate, storedAt: now - HOUR_MS / 2 }] });
    await store({ spans: [spanOf({ storedAgoMs: HOUR_MS, lateMs: 2 * DAY_MS })] });
    await store({
      spans: [
        spanOf({ storedAgoMs: 5 * DAY_MS, lateMs: 0 }),
        { startedAt: now - 5 * DAY_MS, storedAt: now - HOUR_MS },
      ],
    });
    await store({ tenantId: other, spans: [fiveDaysLate] });

    expect(
      await repo.countLateTraces({ projectId: project, since: [WEEK_AGO], until: now }),
    ).toEqual([1]);
  });

  /** @scenario "A late trace is counted from the moment asked for" */
  it("counts from each moment asked for, in the order asked", async () => {
    await store({ spans: [spanOf({ storedAgoMs: 2 * DAY_MS, lateMs: 5 * DAY_MS })] });
    await store({ spans: [spanOf({ storedAgoMs: HOUR_MS, lateMs: 5 * DAY_MS })] });

    const since = [now - DAY_MS, WEEK_AGO, now - HOUR_MS / 2, WEEK_AGO];
    expect(await repo.countLateTraces({ projectId: project, since, until: now })).toEqual([
      1, 2, 0, 2,
    ]);
    expect(await repo.countLateTraces({ projectId: project, since: [], until: now })).toEqual([]);
  });

  /** @scenario "A late trace whose logs arrived before its spans is counted" */
  it("counts a trace whose summary a log dated at its arrival", async () => {
    await store({
      spans: [spanOf({ storedAgoMs: HOUR_MS, lateMs: 5 * DAY_MS })],
      anchoredAt: now - HOUR_MS,
    });

    expect(
      await repo.countLateTraces({ projectId: project, since: [WEEK_AGO], until: now }),
    ).toEqual([1]);
  });

  /** @scenario "Traces whose summaries were rebuilt are not counted as late" */
  it("does not count a trace that arrived on time and whose summary was rebuilt today", async () => {
    await store({
      spans: [spanOf({ storedAgoMs: 30 * DAY_MS, lateMs: 0 })],
      summaryAt: now - HOUR_MS,
    });

    expect(
      await repo.countLateTraces({ projectId: project, since: [WEEK_AGO], until: now }),
    ).toEqual([0]);
  });
});

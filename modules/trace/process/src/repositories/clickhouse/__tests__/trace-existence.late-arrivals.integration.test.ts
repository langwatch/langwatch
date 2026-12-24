/** @vitest-environment node */

/**
 * The traces a batch evaluation's window missed: stored after the window holding their start was
 * read, over the migrated `trace_summaries`.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { ReadTraceWindow } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ClickHouseTraceExistenceRepository } from "../trace-existence.repository.ts";
import { traceResolverFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const now = Date.now();

const clock = (ms: number): string => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

/** A day of traces that closed two days ago, read a minute after it closed. */
const DAY: ReadTraceWindow = {
  startMs: now - 3 * DAY_MS,
  endMs: now - 2 * DAY_MS,
  readAtMs: now - 2 * DAY_MS + MINUTE_MS,
};

describe.skipIf(!testClickHouseConfigured())("late arrivals (real ClickHouse)", () => {
  let ch: ClickHouseClient;
  let repo: ClickHouseTraceExistenceRepository;
  let project: string;
  const projects: string[] = [];

  /** One trace's summary, in as many revisions as `writtenAt` names. */
  async function store(input: {
    trace: string;
    startedAt: number;
    /** The date the summary is stored under, when it is not the trace's start. */
    storedDate?: number;
    storedAt: number;
    arrivedAt?: number | null;
    writtenAt?: number[];
    tenantId?: string;
  }) {
    await ch.insert({
      table: "trace_summaries",
      values: (input.writtenAt ?? [input.storedAt]).map((updatedAt) => ({
        ProjectionId: `proj-${nanoid()}`,
        TenantId: input.tenantId ?? project,
        TraceId: input.trace,
        Version: "v1",
        OccurredAt: clock(input.storedDate ?? input.startedAt),
        EarliestSpanStartMs: input.startedAt,
        FirstSpanArrivedAtMs: input.arrivedAt === undefined ? input.storedAt : input.arrivedAt,
        CreatedAt: clock(input.storedAt),
        UpdatedAt: clock(updatedAt),
        TotalDurationMs: 100,
        SpanCount: 1,
        ContainsErrorStatus: false,
        ContainsOKStatus: true,
        Models: [],
        TokensEstimated: false,
      })),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
  }

  const late = (windows: readonly ReadTraceWindow[], limit = 100) =>
    repo.findLateArrivals({ projectId: project, windows, limit });

  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    repo = ClickHouseTraceExistenceRepository.create({ resolveClient: traceResolverFor(ch) });
  }, 120_000);

  beforeEach(() => {
    project = `late-arrivals-${nanoid(8)}`;
    projects.push(project);
  });

  afterAll(async () => {
    await ch?.exec({
      query: "ALTER TABLE trace_summaries DELETE WHERE TenantId IN ({projects:Array(String)})",
      query_params: { projects },
    });
  });

  /** @scenario "The traces that arrived after a window was read are found by when they were stored" */
  it("finds a trace stored after the read once, and none stored before it", async () => {
    const startedAt = DAY.startMs + HOUR_MS;
    const other = `${project}-other`;
    projects.push(other);
    const lateAt = now - DAY_MS;
    await store({ trace: "late", startedAt, storedAt: lateAt, writtenAt: [lateAt, lateAt + 1000] });
    await store({ trace: "in-time", startedAt, storedAt: startedAt + MINUTE_MS });
    await store({ trace: "next-window", startedAt: DAY.endMs, storedAt: lateAt });
    await store({ trace: "elsewhere", startedAt, storedAt: lateAt, tenantId: other });

    expect(await late([DAY])).toEqual([{ traceId: "late", windowEndMs: DAY.endMs }]);
    expect(await late([])).toEqual([]);
  });

  /** @scenario "The traces that arrived after a window was read are found by when they were stored" */
  it("leaves out a trace that arrived past the limit, or whose summary was only rebuilt", async () => {
    // Over a day before the read; a shorter wait may be our own queue's.
    await store({
      trace: "too-late",
      startedAt: DAY.startMs,
      storedAt: DAY.startMs + 73 * HOUR_MS,
    });
    await store({
      trace: "rebuilt",
      startedAt: DAY.startMs,
      storedAt: now - HOUR_MS,
      arrivedAt: DAY.startMs + MINUTE_MS / 2,
    });
    await store({
      trace: "held-in-our-queue",
      startedAt: DAY.endMs - 2 * MINUTE_MS,
      storedAt: DAY.readAtMs + HOUR_MS,
      arrivedAt: DAY.endMs - MINUTE_MS,
    });

    expect(await late([DAY])).toEqual([{ traceId: "held-in-our-queue", windowEndMs: DAY.endMs }]);
  });

  /** @scenario "The traces that arrived after a window was read are found by when they were stored" */
  it("finds a trace once in each window that holds its stored date, at most the asked number", async () => {
    const week: ReadTraceWindow = { ...DAY, startMs: DAY.endMs - 7 * DAY_MS };
    const nextDay: ReadTraceWindow = {
      startMs: DAY.endMs,
      endMs: DAY.endMs + DAY_MS,
      readAtMs: now - HOUR_MS,
    };
    const reaching: ReadTraceWindow = { ...nextDay, startMs: DAY.startMs };
    await store({ trace: "a", startedAt: DAY.startMs + HOUR_MS, storedAt: now - DAY_MS });
    await store({ trace: "b", startedAt: DAY.startMs + HOUR_MS, storedAt: now - MINUTE_MS });

    expect(await late([week, nextDay, reaching])).toEqual([
      { traceId: "a", windowEndMs: week.endMs },
      { traceId: "b", windowEndMs: week.endMs },
      { traceId: "b", windowEndMs: reaching.endMs },
    ]);
    expect(await late([week, reaching], 1)).toHaveLength(1);
  });

  /** @scenario "A late trace belongs to the window that holds its stored date" */
  it("finds a trace for the window of its stored date, not of its start", async () => {
    const next: ReadTraceWindow = {
      startMs: DAY.endMs,
      endMs: DAY.endMs + DAY_MS,
      readAtMs: DAY.endMs + DAY_MS + MINUTE_MS,
    };
    await store({
      trace: "over-midnight",
      startedAt: DAY.endMs - MINUTE_MS,
      storedDate: DAY.endMs + MINUTE_MS,
      storedAt: next.readAtMs + HOUR_MS,
    });

    expect(await late([DAY, next])).toEqual([
      { traceId: "over-midnight", windowEndMs: next.endMs },
    ]);
  });

  /** @scenario "A full read of one window's late traces goes on in the next run" */
  it("goes on after a trace in the window that names it, and only there", async () => {
    const reaching: ReadTraceWindow = { ...DAY, endMs: DAY.endMs + HOUR_MS };
    for (const trace of ["a", "b", "c"]) {
      await store({ trace, startedAt: DAY.startMs + HOUR_MS, storedAt: now - DAY_MS });
    }

    const found = await late([
      { ...DAY, afterTraceId: "b" },
      { ...reaching, afterTraceId: "" },
    ]);

    expect(found.map(({ traceId, windowEndMs }) => [traceId, windowEndMs - DAY.endMs])).toEqual([
      ["c", 0],
      ["a", HOUR_MS],
      ["b", HOUR_MS],
      ["c", HOUR_MS],
    ]);
  });

  /** @scenario "A late trace of a summary without its first arrival is found by its first write" */
  it("takes the first write as the arrival when the arrival was never stored", async () => {
    const startedAt = DAY.startMs + HOUR_MS;
    await store({ trace: "late", startedAt, storedAt: now - DAY_MS, arrivedAt: null });
    await store({
      trace: "too-late",
      startedAt,
      storedAt: startedAt + 73 * HOUR_MS,
      arrivedAt: null,
    });

    expect(await late([DAY])).toEqual([{ traceId: "late", windowEndMs: DAY.endMs }]);
  });
});

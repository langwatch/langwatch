import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";
import { expect, vi } from "vitest";

import type { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import type { LangWatchQLExecutionRequest } from "../../repositories/langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLFlooredReadService } from "../../services/langwatch-ql-floored-read.service.ts";
import { type LangWatchQLClickHouseHarness, selectRows } from "./lwql-clickhouse-harness.ts";

const flooredRead = LangWatchQLFlooredReadService.create();

/** ClickHouse's MEMORY_LIMIT_EXCEEDED: the run hit the cap, so it is not a measurement. */
export const MEMORY_LIMIT_EXCEEDED = 241;

type StockQuery = { label: string; sql: string };

function fixture(name: string): readonly StockQuery[] {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8"),
  );
}

/** The catalogue's SQL, kept equal to the widgets by the browser package's snapshot test. */
const STOCK = new Map(fixture("stock-widget-queries.json").map((q) => [q.label, q.sql]));
export type Form = "main" | "catalogue";

/** The tenant a run is sent as: its key hash maps to `tenantId`. */
type MeasuredTenant = { name: string; tenantId: string; keyHash: string };

/**
 * A query's SQL in either form: main's, frozen in the `baseline` fixture as the catalogue held it
 * before a fix, or the catalogue's. Throws at once unless each of `labels` has both forms and each
 * of `catalogueOnly` the catalogue's, so a stale fixture fails before any seed is written.
 */
export function stockQueryForms<Compared extends string, CatalogueOnly extends string = never>({
  baseline,
  labels,
  catalogueOnly = [],
}: {
  baseline: string;
  labels: readonly Compared[];
  catalogueOnly?: readonly CatalogueOnly[];
}): (query: { form: Form; label: Compared | CatalogueOnly }) => string {
  const main = new Map(fixture(baseline).map((q) => [q.label, q.sql]));
  const missing = [
    ...labels.filter((label) => !main.has(label)).map((label) => `main ${label}`),
    ...[...labels, ...catalogueOnly]
      .filter((label) => !STOCK.has(label))
      .map((label) => `catalogue ${label}`),
  ];
  if (missing.length > 0) throw new Error(`no SQL for ${missing.join(", ")}`);
  return ({ form, label }) => {
    const sql = (form === "main" ? main : STOCK).get(label);
    if (!sql) throw new Error(`no ${form} SQL for ${label}`);
    return sql;
  };
}

const SHIPPED = DEFAULT_LWQL_RESOURCE_LIMITS;
/** A shipped byte budget, kept in its shipped proportion to the memory cap. */
const scaledToCap = ({ bytes, cap }: { bytes: number; cap: number }) =>
  Math.floor((bytes * cap) / SHIPPED.maxMemoryUsageBytes);

/** Production's ceilings at `cap` on four threads, its spill and join budgets scaled with it. */
export const limitsAt = (cap: number): LangWatchQLResourceLimits => ({
  ...SHIPPED,
  maxMemoryUsageBytes: cap,
  maxThreads: 4,
  maxBytesBeforeExternalGroupBy: scaledToCap({ bytes: SHIPPED.maxBytesBeforeExternalGroupBy, cap }),
  maxBytesBeforeExternalSort: scaledToCap({ bytes: SHIPPED.maxBytesBeforeExternalSort, cap }),
  maxBytesInJoin: scaledToCap({ bytes: SHIPPED.maxBytesInJoin, cap }),
});

type Row = Record<string, unknown>;

/** One run's cost, and the rows it read, from the query log the server wrote for it. */
export type Run = {
  type: string;
  peakBytes: number;
  exceptionCode: number;
  durationMs: number;
  rowsRead: number;
  /** Uncompressed bytes the read took from storage, from `system.query_log.read_bytes`. */
  bytesRead: number;
  /** Parts and marks the read selected: a merge in order opens a stream per part. */
  selectedParts: number;
  selectedMarks: number;
  refusal?: string;
};

const middle = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
export const median = (runs: readonly Run[]): number => middle(runs.map((run) => run.peakBytes));
/** The median peak, a run stopped at the memory limit counted at no less than `cap`. */
export const cappedMedian = ({ runs, cap }: { runs: readonly Run[]; cap: number }): number =>
  middle(
    runs.map((run) =>
      run.exceptionCode === MEMORY_LIMIT_EXCEEDED ? Math.max(run.peakBytes, cap) : run.peakBytes,
    ),
  );
/** The lowest peak: allocator noise only adds to a run, so growth reads cleanest off the floor. */
export const lowest = (runs: readonly Run[]): number =>
  runs.length === 0 ? 0 : Math.min(...runs.map((run) => run.peakBytes));
export const mib = (bytes: number) => Number((bytes / 2 ** 20).toFixed(1));
export const described = (runs: readonly Run[]) =>
  runs
    .map(
      (run) =>
        `${run.type} code ${run.exceptionCode} at ${mib(run.peakBytes)} MiB, ` +
        `${run.rowsRead} rows read`,
    )
    .join("; ");

/**
 * Fails if a run hit the cap, was refused, has a server exception code, or read no rows. No-data
 * runs pass cap and drift checks with a meaningless peak, and capped peak is the cap, not a
 * measure. att-change/change may rightly find none: no version first appears in the seed's period.
 */
export function expectAnswered({ runs, context }: { runs: readonly Run[]; context: string }): void {
  expect(runs.length, context).toBeGreaterThan(0);
  for (const run of runs) {
    expect(
      run.exceptionCode === MEMORY_LIMIT_EXCEEDED,
      `${context} hit the memory cap, so its peak is the cap and not a measure: ${described(runs)}`,
    ).toBe(false);
    expect(run.refusal, `${context}: ${described(runs)}`).toBeUndefined();
    expect(run.exceptionCode, `${context}: ${described(runs)}`).toBe(0);
    expect(run.rowsRead, `${context}: ${described(runs)}`).toBeGreaterThan(0);
  }
}

/** The newest finished or refused query_log entry `comment` names, as one run's cost. */
export async function readQueryLogRun({
  harness,
  comment,
}: {
  harness: LangWatchQLClickHouseHarness;
  comment: string;
}): Promise<Run> {
  return vi.waitFor(
    async () => {
      await harness.applyAsAdmin(["SYSTEM FLUSH LOGS query_log"]);
      const [entry] = await selectRows<{
        type: string;
        memory_usage: string;
        exception_code: string;
        query_duration_ms: string;
        read_rows: string;
        read_bytes: string;
        selected_parts: string;
        selected_marks: string;
      }>(
        harness.admin,
        `SELECT type, memory_usage, exception_code, query_duration_ms, read_rows, read_bytes, ` +
          `ProfileEvents['SelectedParts'] AS selected_parts, ` +
          `ProfileEvents['SelectedMarks'] AS selected_marks ` +
          `FROM system.query_log ` +
          `WHERE log_comment = '${comment}' AND type != 'QueryStart' ` +
          `ORDER BY event_time_microseconds DESC LIMIT 1`,
      );
      if (!entry) {
        throw new Error(`no query_log entry for ${comment}: its peak would be invented`);
      }
      return {
        type: entry.type,
        peakBytes: Number(entry.memory_usage),
        exceptionCode: Number(entry.exception_code),
        durationMs: Number(entry.query_duration_ms),
        rowsRead: Number(entry.read_rows),
        bytesRead: Number(entry.read_bytes),
        selectedParts: Number(entry.selected_parts),
        selectedMarks: Number(entry.selected_marks),
      };
    },
    { timeout: 15_000, interval: 250 },
  );
}

/**
 * Runs queries as the service sends them, over `views` with the board's `parameters`, and reads
 * each one's cost from the query log. Main's form reads `mainViews` where its views differed.
 */
export function createMeasurer<Label extends string>({
  harness,
  executor,
  sqlOf,
  parameters,
  views,
  mainViews = views,
}: {
  harness: () => LangWatchQLClickHouseHarness;
  executor: () => ClickHouseLangWatchQLExecutorRepository;
  sqlOf: (query: { form: Form; label: Label }) => string;
  parameters: LangWatchQLExecutionRequest["parameters"];
  views: readonly LangWatchQLViewDefinition[];
  mainViews?: readonly LangWatchQLViewDefinition[];
}) {
  /**
   * One per measurer: each counts its runs from 1, and system.query_log outlives a file run in a
   * reused container, so a shared token would let a lookup find another measurer's or run's entry.
   */
  const measurerToken = randomUUID().replaceAll("-", "");
  let runCount = 0;
  const measurements = new Map<string, Promise<Run[]>>();
  /** Each query's latest answer, by the key of its measurement. */
  const answers = new Map<string, readonly Row[]>();

  type MeasuredQuery = { form: Form; label: Label; tenant: MeasuredTenant };
  const keyOf = ({ form, label, tenant }: MeasuredQuery) =>
    JSON.stringify({ form, label, tenant: tenant.name });

  /**
   * One run through the floored read and the shipped executor, as the service sends it. Each run
   * names its own project, carrying this measurer's token, so its entry is found exactly.
   */
  async function runOnce({
    form,
    tenant,
    sql,
    key,
  }: {
    form: Form;
    tenant: MeasuredTenant;
    sql: string;
    key: string;
  }): Promise<Run> {
    runCount += 1;
    const projectIds = [`${tenant.tenantId}-${measurerToken}-run-${runCount}`];
    let refusal: string | undefined;
    try {
      const answer = await flooredRead.execute({
        executor: executor(),
        request: { sql, parameters, tenantCapability: tenant.keyHash, projectIds },
        database: harness().names.database,
        views: form === "main" ? mainViews : views,
      });
      answers.set(key, answer.rows);
    } catch (error) {
      // The query log carries the server's code; the executor's handled code is printed beside it.
      refusal = String((error as { code?: unknown } | null)?.code ?? error);
    }
    const run = await readQueryLogRun({
      harness: harness(),
      comment: lwqlLogComment({ projectIds }),
    });
    return refusal === undefined ? run : { ...run, refusal };
  }

  /**
   * Each form, query and tenant runs `runs` times a file run, shared by every comparison, or once
   * if `isSettled` finds the first peak clear of its bound: more runs then change no verdict.
   */
  function measured({
    form,
    label,
    tenant,
    runs: count,
    isSettled = () => false,
  }: {
    form: Form;
    label: Label;
    tenant: MeasuredTenant;
    runs: number;
    isSettled?: (run: Run) => boolean;
  }): Promise<Run[]> {
    const key = keyOf({ form, label, tenant });
    const known = measurements.get(key);
    if (known) return known;
    const pending = (async () => {
      const runs: Run[] = [];
      for (let n = 0; n < count; n++) {
        const run = await runOnce({ form, tenant, sql: sqlOf({ form, label }), key });
        runs.push(run);
        if (n === 0 && run.exceptionCode === 0 && isSettled(run)) break;
      }
      return runs;
    })();
    measurements.set(key, pending);
    return pending;
  }

  /** The rows a measured query returned, so no test runs it again to read them. */
  async function measuredRows(query: MeasuredQuery): Promise<readonly Row[]> {
    const key = keyOf(query);
    await measurements.get(key);
    const rows = answers.get(key);
    if (!rows) throw new Error(`no measured answer for ${key}`);
    return rows;
  }

  return { measured, measuredRows, measurements };
}

import type { Named } from "@langwatch/module";
import { z } from "zod";

const storedErrorRowSchema = z.object({ key: z.string(), traceIds: z.array(z.string()) });

/**
 * Rows written or kept whose erasure check could not run yet. A pending page's check is run first
 * on retry; `unroutableErasureChecks` keeps every check of a tenant no route reaches, owed.
 */
const pendingErasureCheckSchema = z.object({
  tenantId: z.string(),
  rows: z.array(storedErrorRowSchema),
  writtenKeys: z.array(z.string()),
  keptKeys: z.array(z.string()).default([]),
});

/** The last key swept in a tenant's week; a null `afterKey` means the whole week was. */
const positionSchema = z.object({
  tenantId: z.string(),
  week: z.number(),
  afterKey: z.string().nullable(),
});
type Position = z.infer<typeof positionSchema>;

/**
 * Where a sweep stopped: at `position`, else after `afterTenantId`. Counts add up across runs;
 * `keptRows` and `skippedTenants` name the first 100 rows no copy can replace and tenants no
 * route reaches; `keptByTenant` counts the kept rows of the first 100 tenants.
 */
const storedErrorRedactionReportSchemaDefinition = z.object({
  afterTenantId: z.string(),
  /**
   * An older release kept a key across all weeks here, which places no row in a week: its tenant
   * is swept again from its first week. Always written null, so an older release does the same.
   */
  inTenant: z.null().catch(null),
  position: positionSchema.nullable().default(null),
  tenants: z.number(),
  rowsSeen: z.number(),
  rowsRewritten: z.number(),
  rowsKept: z.number().default(0),
  keptRows: z.array(z.object({ tenantId: z.string(), key: z.string() })).default([]),
  keptByTenant: z.array(z.object({ tenantId: z.string(), rows: z.number() })).default([]),
  tenantsSkipped: z.number().default(0),
  skippedTenants: z.array(z.string()).default([]),
  pendingErasureCheck: pendingErasureCheckSchema.nullable().default(null),
  unroutableErasureChecks: z.array(pendingErasureCheckSchema).default([]),
});
export interface StoredErrorRedactionReportSchema extends Named<
  typeof storedErrorRedactionReportSchemaDefinition
> {}
export const storedErrorRedactionReportSchema: StoredErrorRedactionReportSchema =
  storedErrorRedactionReportSchemaDefinition;
export type StoredErrorRedactionReport = z.infer<typeof storedErrorRedactionReportSchema>;

/** A stored row a sweep reads: its key, and the traces it is of, for the erasure check. */
export interface StoredErrorRow {
  key: string;
  traceIds: readonly string[];
}

/** One page of a week: the newest version of each row, and the key the next page starts after. */
export interface StoredErrorPage<Row extends StoredErrorRow> {
  rows: Row[];
  /** The last key the page looked at; null when the week holds no more. */
  nextKey: string | null;
}

/**
 * The stored rows a sweep walks: one owner's table, its tenants in order, each tenant's weeks
 * (the table's partitions, as `toYearWeek`), each week's rows by the table's sort key.
 */
export interface StoredErrorRows<Row extends StoredErrorRow> {
  findTenantsWithSecretShapedErrors(params: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]>;
  /** The weeks after `afterWeek` the tenant has rows in, in order. */
  findWeeks(params: { tenantId: string; afterWeek: number }): Promise<number[]>;
  /** The newest version in the week of each row holding a key-shaped text, after `afterKey`. */
  findRowsWithSecretShapedErrors(params: {
    tenantId: string;
    week: number;
    afterKey: string;
    limit: number;
  }): Promise<StoredErrorPage<Row>>;
  /** Writes the row's texts as a new version in its week (see `StoredErrorRewrite`). */
  rewriteErrorTexts(params: {
    tenantId: string;
    week: number;
    row: Row;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite>;
  /** Deletes the rows' versions of their traces, as the erasure of those does (ADR-217). */
  eraseRows(params: { tenantId: string; rows: StoredErrorRow[] }): Promise<void>;
}

/**
 * What a rewrite did: wrote a newer version; found a newer version in the week than the one read
 * (read the row again); or kept a row no copy can replace in place, which the sweep passes.
 */
export type StoredErrorRewrite = "written" | "replaced" | "kept";

/** Listing tenants scans every later tenant's texts whatever the limit: one list holds them all. */
const TENANT_PAGE = 10_000;
/** How often a page is read again for a row a newer version replaced while it was rewritten. */
const STALE_REREADS = 3;
const ROW_PAGE = 200;
const BEFORE_FIRST_WEEK = 0;

const EMPTY_REPORT: StoredErrorRedactionReport = {
  afterTenantId: "",
  inTenant: null,
  position: null,
  tenants: 0,
  rowsSeen: 0,
  rowsRewritten: 0,
  rowsKept: 0,
  keptRows: [],
  keptByTenant: [],
  tenantsSkipped: 0,
  skippedTenants: [],
  pendingErasureCheck: null,
  unroutableErasureChecks: [],
};

interface Sweep<Row extends StoredErrorRow> {
  rows: StoredErrorRows<Row>;
  /** The row with its error texts redacted; equal to it when none held a key. */
  redact: (row: Row) => Row;
  /** The asked traces deleted forever, from the removal store itself; a failed lookup throws. */
  findErasedTraceIds: (params: { tenantId: string; traceIds: string[] }) => Promise<string[]>;
  dryRun: boolean;
  signal: AbortSignal;
  save: (report: StoredErrorRedactionReport) => Promise<void>;
  /** Sweeps this tenant alone; every tenant holding a key-shaped text when absent. */
  onlyTenantId?: string;
  /** The rows kept of every tenant, for the log: the checkpoint names `MAX_KEPT_TENANTS` only. */
  keptRowCounts: Map<string, number>;
}

/** The rows a sweep kept, by tenant id and count, never by key or text. */
export type StoredErrorKeptCounts = Pick<StoredErrorRedactionReport, "rowsKept" | "keptByTenant">;

const isSameRow = <Row>(left: Row, right: Row): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** The rows of a page that stay written and kept once its erasure check has run. */
interface PageOutcome {
  written: number;
  kept: string[];
}

/** What rewriting a page did: the rows written and kept, and the first a newer version replaced. */
interface PageRewrite {
  written: Set<string>;
  kept: string[];
  firstStaleKey: string | null;
}

/**
 * Writes each changed row into `written` as it goes, so a caller sees the rows written before a
 * failure; returns the first row a newer version replaced, and the rows kept before it, since the
 * page is read again from there.
 */
async function rewriteAll<Row extends StoredErrorRow>({
  rows,
  tenantId,
  week,
  changed,
  signal,
  written,
}: {
  rows: StoredErrorRows<Row>;
  tenantId: string;
  week: number;
  changed: Row[];
  signal: AbortSignal;
  written: Set<string>;
}): Promise<PageRewrite> {
  const kept: string[] = [];
  let firstStaleKey: string | null = null;
  for (const row of changed) {
    signal.throwIfAborted();
    const outcome = await rows.rewriteErrorTexts({ tenantId, week, row, signal });
    if (outcome === "written") written.add(row.key);
    if (outcome === "kept" && firstStaleKey === null) kept.push(row.key);
    if (outcome === "replaced") firstStaleKey ??= row.key;
  }
  return { written, kept, firstStaleKey };
}

/**
 * Deletes the rows just written whose trace was erased meanwhile: an erasure's delete that ran
 * while a copy was being inserted misses the copy. Returns the keys it deleted.
 */
async function eraseCopiesOfErasedTraces<Row extends StoredErrorRow>({
  rows,
  tenantId,
  changed,
  findErasedTraceIds,
}: {
  rows: StoredErrorRows<Row>;
  tenantId: string;
  changed: readonly StoredErrorRow[];
  findErasedTraceIds: Sweep<Row>["findErasedTraceIds"];
}): Promise<Set<string>> {
  const traceIds = [...new Set(changed.flatMap((row) => row.traceIds))];
  if (traceIds.length === 0) return new Set();
  const erased = new Set(await findErasedTraceIds({ tenantId, traceIds }));
  const ofErased = changed.filter((row) => row.traceIds.some((traceId) => erased.has(traceId)));
  if (ofErased.length > 0) await rows.eraseRows({ tenantId, rows: ofErased });
  return new Set(ofErased.map((row) => row.key));
}

/**
 * Saves the checkpoint of a failed run and rethrows its error. When the save fails too, both are
 * thrown together, the run's error first and as the cause, so a refusal is still recognised.
 */
async function saveThenRethrow({
  save,
  report,
  error,
}: {
  save: Sweep<StoredErrorRow>["save"];
  report: StoredErrorRedactionReport;
  error: unknown;
}): Promise<never> {
  try {
    await save(report);
  } catch (saveError) {
    throw new AggregateError(
      [error, saveError],
      "The step failed and its checkpoint could not be saved",
      { cause: error },
    );
  }
  throw error;
}

/** The rows of an erasure check it did not delete. */
function leftAfterErasure({
  check: { writtenKeys, keptKeys },
  erased,
}: {
  check: NonNullable<StoredErrorRedactionReport["pendingErasureCheck"]>;
  erased: ReadonlySet<string>;
}): PageOutcome {
  return {
    written: writtenKeys.filter((key) => !erased.has(key)).length,
    kept: keptKeys.filter((key) => !erased.has(key)),
  };
}

/**
 * Runs the erasure check of a page's rows and answers those that stay. When the lookup
 * fails, the page is saved as done with its check pending, and the step fails: a retry runs the
 * check first, so a copy of an erased trace never outlives the step.
 */
async function checkErasures<Row extends StoredErrorRow>({
  sweep: { rows, findErasedTraceIds, save },
  pending,
  afterPage,
}: {
  sweep: Pick<Sweep<Row>, "rows" | "findErasedTraceIds" | "save">;
  pending: NonNullable<StoredErrorRedactionReport["pendingErasureCheck"]>;
  afterPage: StoredErrorRedactionReport;
}): Promise<PageOutcome> {
  try {
    const erased = await eraseCopiesOfErasedTraces({
      rows,
      tenantId: pending.tenantId,
      changed: pending.rows,
      findErasedTraceIds,
    });
    return leftAfterErasure({ check: pending, erased });
  } catch (error) {
    return saveThenRethrow({
      save,
      report: { ...afterPage, pendingErasureCheck: pending },
      error,
    });
  }
}

/**
 * Rewrites one page with its erasure check saved first, so a run that fails mid-page still checks
 * the page's copies; on a failure the check is saved again with the rows written until then.
 */
async function rewritePage<Row extends StoredErrorRow>({
  sweep: { rows, signal, save },
  tenantId,
  week,
  changed,
  checkRows,
  progress,
  before,
}: {
  sweep: Pick<Sweep<Row>, "rows" | "signal" | "save">;
  tenantId: string;
  week: number;
  changed: Row[];
  checkRows: NonNullable<StoredErrorRedactionReport["pendingErasureCheck"]>["rows"];
  progress: { current: StoredErrorRedactionReport };
  before: StoredErrorRedactionReport;
}): Promise<PageRewrite> {
  const written = new Set<string>();
  const checkpoint = (): StoredErrorRedactionReport => ({
    ...before,
    pendingErasureCheck: {
      tenantId,
      rows: checkRows,
      writtenKeys: [...written],
      // The position is still before the page, so its kept rows are read and counted again.
      keptKeys: [],
    },
  });
  progress.current = checkpoint();
  await save(progress.current);
  try {
    return await rewriteAll({ rows, tenantId, week, changed, signal, written });
  } catch (error) {
    progress.current = checkpoint();
    return saveThenRethrow({ save, report: progress.current, error });
  }
}

/**
 * Where the sweep is after a page: past it, or just before a replaced row, so that row's newest
 * version is read again.
 */
function positionAfter<Row extends StoredErrorRow>({
  page: { rows, nextKey },
  from,
  staleKey,
}: {
  page: StoredErrorPage<Row>;
  from: Position;
  staleKey: string | null;
}): Position {
  if (staleKey === null) return { ...from, afterKey: nextKey };
  const index = rows.findIndex((row) => row.key === staleKey);
  return index > 0 ? { ...from, afterKey: rows[index - 1]!.key } : from;
}

/**
 * The router refused the tenant because its project, and so its organisation, is gone. Its rows
 * cannot be reached on any instance, so the sweep passes the tenant instead of failing forever.
 */
export function isUnroutableTenant({
  error,
  tenantId,
}: {
  error: unknown;
  tenantId: string;
}): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause.name === "UnknownTenantError") {
      return !("tenantId" in cause) || cause.tenantId === tenantId;
    }
  }
  return false;
}

const MAX_SKIPPED_TENANTS = 100;

/**
 * Counts a tenant no route reaches, naming the first `MAX_SKIPPED_TENANTS`; its pending erasure
 * check is kept to retry, since a copy it covers may outlive an erasure once the route answers.
 */
function withSkipped({
  report,
  tenantId,
}: {
  report: StoredErrorRedactionReport;
  tenantId: string;
}): StoredErrorRedactionReport {
  const pending = report.pendingErasureCheck;
  return {
    ...report,
    pendingErasureCheck: null,
    unroutableErasureChecks:
      pending === null
        ? report.unroutableErasureChecks
        : [...report.unroutableErasureChecks, pending],
    tenantsSkipped: report.tenantsSkipped + 1,
    skippedTenants: [...report.skippedTenants, tenantId].slice(0, MAX_SKIPPED_TENANTS),
  };
}

/** One tenant's rows from `position` on, a week at a time; a tenant no route reaches is passed. */
async function sweepTenant<Row extends StoredErrorRow>(params: {
  sweep: Sweep<Row>;
  position: Position;
  report: StoredErrorRedactionReport;
}): Promise<StoredErrorRedactionReport> {
  const { tenantId } = params.position;
  const progress = { current: params.report };
  try {
    return await sweepTenantWeeks({ ...params, progress });
  } catch (error) {
    if (!isUnroutableTenant({ error, tenantId })) throw error;
    return withSkipped({ report: progress.current, tenantId });
  }
}

/** The tenant's weeks in order, listed again at the end for one that started meanwhile. */
async function sweepTenantWeeks<Row extends StoredErrorRow>({
  sweep,
  position: { tenantId, week, afterKey },
  report,
  progress,
}: {
  sweep: Sweep<Row>;
  position: Position;
  report: StoredErrorRedactionReport;
  progress: { current: StoredErrorRedactionReport };
}): Promise<StoredErrorRedactionReport> {
  let current = report;
  let afterWeek = week;
  if (afterKey !== null) {
    current = await sweepWeekPages({ sweep, tenantId, week, afterKey, report, progress });
  }
  for (;;) {
    sweep.signal.throwIfAborted();
    const weeks = await sweep.rows.findWeeks({ tenantId, afterWeek });
    if (weeks.length === 0) return current;
    for (const next of weeks) {
      const from = { tenantId, week: next, afterKey: "" };
      current = await sweepWeekPages({ sweep, ...from, report: current, progress });
      afterWeek = next;
    }
  }
}

/** One week of a tenant from `afterKey` on, a page at a time, saving after each page. */
async function sweepWeekPages<Row extends StoredErrorRow>({
  sweep: { rows, redact, findErasedTraceIds, dryRun, signal, save, keptRowCounts },
  tenantId,
  week,
  afterKey,
  report,
  progress,
}: {
  sweep: Sweep<Row>;
  tenantId: string;
  week: number;
  afterKey: string;
  report: StoredErrorRedactionReport;
  /** The report as of the last finished page, for the caller when the tenant is passed. */
  progress: { current: StoredErrorRedactionReport };
}): Promise<StoredErrorRedactionReport> {
  let current = report;
  let cursor = afterKey;
  let rereads = 0;
  let lastStaleKey: string | null = null;
  for (;;) {
    signal.throwIfAborted();
    const page = await rows.findRowsWithSecretShapedErrors({
      tenantId,
      week,
      afterKey: cursor,
      limit: ROW_PAGE,
    });
    const rowsSeen = current.rowsSeen + page.rows.length;
    const changed = page.rows
      .map(redact)
      .filter((row, index) => !isSameRow(row, page.rows[index]!));
    let outcome: PageOutcome = { written: changed.length, kept: [] };
    let firstStaleKey: string | null = null;
    if (!dryRun && changed.length > 0) {
      const checkRows = changed.map(({ key, traceIds }) => ({ key, traceIds: [...traceIds] }));
      const rewrite = await rewritePage({
        sweep: { rows, signal, save },
        tenantId,
        week,
        changed,
        checkRows,
        progress,
        before: current,
      });
      firstStaleKey = rewrite.firstStaleKey;
      const afterPage = {
        ...current,
        position: positionAfter({
          page,
          from: { tenantId, week, afterKey: cursor },
          staleKey: firstStaleKey,
        }),
        rowsSeen,
      };
      const pending = {
        tenantId,
        rows: checkRows,
        writtenKeys: [...rewrite.written],
        keptKeys: rewrite.kept,
      };
      progress.current = { ...afterPage, pendingErasureCheck: pending };
      outcome = await checkErasures({
        sweep: { rows, findErasedTraceIds, save },
        pending,
        afterPage,
      });
    }
    rereads = firstStaleKey !== null && firstStaleKey === lastStaleKey ? rereads + 1 : 1;
    lastStaleKey = firstStaleKey;
    const position = positionAfter({
      page,
      from: { tenantId, week, afterKey: cursor },
      staleKey: firstStaleKey,
    });
    current = {
      ...current,
      position,
      rowsSeen,
      rowsRewritten: current.rowsRewritten + outcome.written,
      ...withKept({ report: current, tenantId, keys: outcome.kept, keptRowCounts }),
    };
    progress.current = current;
    if (!dryRun) await save(current);
    if (firstStaleKey !== null && rereads > STALE_REREADS) {
      throw new StoredErrorRowKeptChangingError({ tenantId, key: firstStaleKey });
    }
    if (position.afterKey === null) return current;
    cursor = position.afterKey;
  }
}

const MAX_KEPT_ROWS = 100;
const MAX_KEPT_TENANTS = 100;

/** Adds the rows kept on one page to the counts, and their keys up to `MAX_KEPT_ROWS`. */
function withKept({
  report,
  tenantId,
  keys,
  keptRowCounts,
}: {
  report: StoredErrorRedactionReport;
  tenantId: string;
  keys: string[];
  keptRowCounts: Map<string, number>;
}): Pick<StoredErrorRedactionReport, "rowsKept" | "keptRows" | "keptByTenant"> {
  if (keys.length === 0) {
    const { rowsKept, keptRows, keptByTenant } = report;
    return { rowsKept, keptRows, keptByTenant };
  }
  keptRowCounts.set(tenantId, (keptRowCounts.get(tenantId) ?? 0) + keys.length);
  const named = keys.map((key) => ({ tenantId, key }));
  const counted = report.keptByTenant.find((tenant) => tenant.tenantId === tenantId)?.rows ?? 0;
  const others = report.keptByTenant.filter((tenant) => tenant.tenantId !== tenantId);
  return {
    rowsKept: report.rowsKept + keys.length,
    keptRows: [...report.keptRows, ...named].slice(0, MAX_KEPT_ROWS),
    keptByTenant: [...others, { tenantId, rows: counted + keys.length }].slice(0, MAX_KEPT_TENANTS),
  };
}

/** The erasure check a failed run left pending; a tenant no route reaches is passed. */
async function resumeErasureCheck<Row extends StoredErrorRow>({
  sweep,
  report,
  pending,
}: {
  sweep: Sweep<Row>;
  report: StoredErrorRedactionReport;
  pending: NonNullable<StoredErrorRedactionReport["pendingErasureCheck"]>;
}): Promise<StoredErrorRedactionReport> {
  try {
    const { written, kept } = await checkErasures({ sweep, pending, afterPage: report });
    return {
      ...report,
      rowsRewritten: report.rowsRewritten + written,
      ...withKept({
        report,
        tenantId: pending.tenantId,
        keys: kept,
        keptRowCounts: sweep.keptRowCounts,
      }),
      pendingErasureCheck: null,
    };
  } catch (error) {
    if (!isUnroutableTenant({ error, tenantId: pending.tenantId })) throw error;
    return {
      ...withSkipped({
        report: { ...report, pendingErasureCheck: pending },
        tenantId: pending.tenantId,
      }),
      afterTenantId: pending.tenantId,
      position: null,
      tenants: report.tenants + 1,
    };
  }
}

/** Retries the erasure checks of tenants no route reached; those still unroutable stay. */
async function retryUnroutableErasureChecks<Row extends StoredErrorRow>({
  sweep: { rows, findErasedTraceIds, keptRowCounts },
  report,
}: {
  sweep: Sweep<Row>;
  report: StoredErrorRedactionReport;
}): Promise<StoredErrorRedactionReport> {
  const still: StoredErrorRedactionReport["unroutableErasureChecks"] = [];
  let current = report;
  for (const check of report.unroutableErasureChecks) {
    try {
      const erased = await eraseCopiesOfErasedTraces({
        rows,
        tenantId: check.tenantId,
        changed: check.rows,
        findErasedTraceIds,
      });
      const { written, kept } = leftAfterErasure({ check, erased });
      current = {
        ...current,
        rowsRewritten: current.rowsRewritten + written,
        ...withKept({ report: current, tenantId: check.tenantId, keys: kept, keptRowCounts }),
      };
    } catch (error) {
      if (!isUnroutableTenant({ error, tenantId: check.tenantId })) throw error;
      still.push(check);
    }
  }
  return { ...current, unroutableErasureChecks: still };
}

/** Runs the erasure checks earlier runs left: those of unroutable tenants, then the pending one. */
async function runLeftErasureChecks<Row extends StoredErrorRow>({
  sweep,
  report,
}: {
  sweep: Sweep<Row>;
  report: StoredErrorRedactionReport;
}): Promise<StoredErrorRedactionReport> {
  let current = report;
  if (current.unroutableErasureChecks.length > 0) {
    current = await retryUnroutableErasureChecks({ sweep, report: current });
    await sweep.save(current);
  }
  if (current.pendingErasureCheck !== null) {
    current = await resumeErasureCheck({
      sweep,
      report: current,
      pending: current.pendingErasureCheck,
    });
    await sweep.save(current);
  }
  return current;
}

/** A row a newer version replaced on every re-read; the checkpoint stays before it. */
export class StoredErrorRowKeptChangingError extends Error {
  readonly code = "stored_error_row_kept_changing" as const;
  constructor(readonly at: { tenantId: string; key: string }) {
    super(
      `Stored row ${at.key} of tenant ${at.tenantId} changed on every rewrite; retry the step.`,
    );
    this.name = "StoredErrorRowKeptChangingError";
  }
}

/**
 * Erasure checks of tenants no route reaches are still owed at the end of a sweep. The step fails
 * so it stays retryable; a run once their route answers again runs them and finishes.
 */
export class StoredErrorErasureChecksOwedError extends Error {
  readonly code = "stored_error_erasure_checks_owed" as const;
  constructor(readonly tenantIds: string[]) {
    super(
      `Erasure checks of stored error copies wait on tenants no route reaches (${tenantIds.join(", ")}); retry the step once they route again.`,
    );
    this.name = "StoredErrorErasureChecksOwedError";
  }
}

/** The finished sweep's report, refused while erasure checks are still owed. */
function finished({
  report,
  dryRun,
}: {
  report: StoredErrorRedactionReport;
  dryRun: boolean;
}): StoredErrorRedactionReport {
  if (dryRun || report.unroutableErasureChecks.length === 0) return report;
  const tenantIds = [...new Set(report.unroutableErasureChecks.map((check) => check.tenantId))];
  throw new StoredErrorErasureChecksOwedError(tenantIds);
}

/**
 * Rewrites every stored row whose error text `redact` changes, tenant by tenant and week by week,
 * saving after each page. A dry run counts what it would rewrite and saves nothing; a second run
 * rewrites nothing. `logKept` gets the rows kept on the pages finished when the run ends or fails.
 */
export async function redactStoredErrorTexts<Row extends StoredErrorRow>({
  resumeFrom,
  logKept,
  ...sweep
}: Omit<Sweep<Row>, "keptRowCounts"> & {
  resumeFrom: unknown;
  logKept: (kept: StoredErrorKeptCounts) => void;
}): Promise<StoredErrorRedactionReport> {
  const resumed = storedErrorRedactionReportSchema.safeParse(resumeFrom);
  let last = resumed.success ? resumed.data : EMPTY_REPORT;
  const keptRowCounts = new Map(last.keptByTenant.map(({ tenantId, rows }) => [tenantId, rows]));
  const save = async (report: StoredErrorRedactionReport): Promise<void> => {
    last = report;
    await sweep.save(report);
  };
  try {
    return await sweepAllTenants({ sweep: { ...sweep, save, keptRowCounts }, from: last });
  } finally {
    const keptByTenant = [...keptRowCounts].map(([tenantId, rows]) => ({ tenantId, rows }));
    if (last.rowsKept > 0) logKept({ rowsKept: last.rowsKept, keptByTenant });
  }
}

/** The tenants left to sweep: the table's own, or the only one asked for until it is done. */
async function findTenantsAfter<Row extends StoredErrorRow>({
  sweep: { rows, onlyTenantId },
  afterTenantId,
}: {
  sweep: Sweep<Row>;
  afterTenantId: string;
}): Promise<string[]> {
  if (onlyTenantId !== undefined) return afterTenantId === onlyTenantId ? [] : [onlyTenantId];
  return rows.findTenantsWithSecretShapedErrors({ afterTenantId, limit: TENANT_PAGE });
}

/** Runs the erasure checks left owed, then sweeps every tenant from where `from` stopped. */
async function sweepAllTenants<Row extends StoredErrorRow>({
  sweep,
  from,
}: {
  sweep: Sweep<Row>;
  from: StoredErrorRedactionReport;
}): Promise<StoredErrorRedactionReport> {
  let report = from;

  if (!sweep.dryRun) report = await runLeftErasureChecks({ sweep, report });

  if (report.position !== null) {
    const { tenantId } = report.position;
    report = await sweepTenant({ sweep, position: report.position, report });
    report = { ...report, afterTenantId: tenantId, position: null, tenants: report.tenants + 1 };
    if (!sweep.dryRun) await sweep.save(report);
  }
  for (;;) {
    const tenants = await findTenantsAfter({ sweep, afterTenantId: report.afterTenantId });
    if (tenants.length === 0) return finished({ report, dryRun: sweep.dryRun });
    for (const tenantId of tenants) {
      const position = { tenantId, week: BEFORE_FIRST_WEEK, afterKey: null };
      report = await sweepTenant({ sweep, position, report });
      report = { ...report, afterTenantId: tenantId, position: null, tenants: report.tenants + 1 };
      if (!sweep.dryRun) await sweep.save(report);
    }
  }
}

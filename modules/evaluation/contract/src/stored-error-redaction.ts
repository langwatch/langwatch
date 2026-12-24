import type { Named } from "@langwatch/module";
import { z } from "zod";

const storedErrorRowSchema = z.object({ key: z.string(), traceIds: z.array(z.string()) });

/**
 * Where a sweep stopped, and the rows written whose erasure check could not run yet. Counts add
 * up across runs; `keptRows` and `skippedTenants` name the first 100 rows no copy can replace and
 * tenants no route reaches; `unroutableErasureChecks` keeps every check of such a tenant, owed.
 */
const pendingErasureCheckSchema = z.object({
  tenantId: z.string(),
  rows: z.array(storedErrorRowSchema),
  writtenKeys: z.array(z.string()),
});

const storedErrorRedactionReportSchemaDefinition = z.object({
  afterTenantId: z.string(),
  inTenant: z.object({ tenantId: z.string(), afterKey: z.string() }).nullable(),
  tenants: z.number(),
  rowsSeen: z.number(),
  rowsRewritten: z.number(),
  rowsKept: z.number().default(0),
  keptRows: z.array(z.object({ tenantId: z.string(), key: z.string() })).default([]),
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

/** The stored rows a sweep walks: one owner's table, its tenants in order, each tenant's rows. */
export interface StoredErrorRows<Row extends StoredErrorRow> {
  findTenantsWithSecretShapedErrors(params: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]>;
  findRowsWithSecretShapedErrors(params: {
    tenantId: string;
    afterKey: string;
    limit: number;
  }): Promise<Row[]>;
  /** Writes the row's texts as a new version (see `StoredErrorRewrite`). */
  rewriteErrorTexts(params: {
    tenantId: string;
    row: Row;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite>;
  /** Deletes every version of the rows, as the erasure of their traces does (ADR-217). */
  eraseRows(params: { tenantId: string; rows: StoredErrorRow[] }): Promise<void>;
}

/**
 * What a rewrite did: wrote a newer version; found a newer version than the one read (read the
 * row again); or kept a row no copy can replace in place, which the sweep passes.
 */
export type StoredErrorRewrite = "written" | "replaced" | "kept";

const TENANT_PAGE = 100;
/** How often a page is read again for a row a newer version replaced while it was rewritten. */
const STALE_REREADS = 3;
const ROW_PAGE = 200;

const EMPTY_REPORT: StoredErrorRedactionReport = {
  afterTenantId: "",
  inTenant: null,
  tenants: 0,
  rowsSeen: 0,
  rowsRewritten: 0,
  rowsKept: 0,
  keptRows: [],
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
}

const isSameRow = <Row>(left: Row, right: Row): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** What rewriting a page did: the rows written and kept, and the first a newer version replaced. */
interface PageRewrite {
  written: Set<string>;
  kept: string[];
  firstStaleKey: string | null;
}

/**
 * Writes each changed row into `written` as it goes, so a caller sees the rows written before a
 * failure; returns the rows kept and the first a newer version replaced.
 */
async function rewriteAll<Row extends StoredErrorRow>({
  rows,
  tenantId,
  changed,
  signal,
  written,
}: {
  rows: StoredErrorRows<Row>;
  tenantId: string;
  changed: Row[];
  signal: AbortSignal;
  written: Set<string>;
}): Promise<PageRewrite> {
  const kept: string[] = [];
  let firstStaleKey: string | null = null;
  for (const row of changed) {
    signal.throwIfAborted();
    const outcome = await rows.rewriteErrorTexts({ tenantId, row, signal });
    if (outcome === "written") written.add(row.key);
    if (outcome === "kept") kept.push(row.key);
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

/**
 * Runs the erasure check of rows just written and answers how many stay written. When the lookup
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
}): Promise<number> {
  try {
    const erased = await eraseCopiesOfErasedTraces({
      rows,
      tenantId: pending.tenantId,
      changed: pending.rows,
      findErasedTraceIds,
    });
    return pending.writtenKeys.filter((key) => !erased.has(key)).length;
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
  changed,
  checkRows,
  progress,
  before,
}: {
  sweep: Pick<Sweep<Row>, "rows" | "signal" | "save">;
  tenantId: string;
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
    },
  });
  progress.current = checkpoint();
  await save(progress.current);
  try {
    return await rewriteAll({ rows, tenantId, changed, signal, written });
  } catch (error) {
    progress.current = checkpoint();
    return saveThenRethrow({ save, report: progress.current, error });
  }
}

/** Where the next page starts: just before a replaced row, so its newest version is read again. */
function nextCursor<Row extends StoredErrorRow>({
  page,
  cursor,
  staleKey,
}: {
  page: Row[];
  cursor: string;
  staleKey: string | null;
}): string {
  if (staleKey === null) return page.at(-1)!.key;
  const index = page.findIndex((row) => row.key === staleKey);
  return index > 0 ? page[index - 1]!.key : cursor;
}

/**
 * The router refused the tenant because its project, and so its organisation, is gone. Its rows
 * cannot be reached on any instance, so the sweep passes the tenant instead of failing forever.
 */
function isUnroutableTenant({ error, tenantId }: { error: unknown; tenantId: string }): boolean {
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

/** One tenant's rows from `afterKey` on, a page at a time; a tenant no route reaches is passed. */
async function sweepTenant<Row extends StoredErrorRow>(params: {
  sweep: Sweep<Row>;
  tenantId: string;
  afterKey: string;
  report: StoredErrorRedactionReport;
}): Promise<StoredErrorRedactionReport> {
  const progress = { current: params.report };
  try {
    return await sweepTenantPages({ ...params, progress });
  } catch (error) {
    if (!isUnroutableTenant({ error, tenantId: params.tenantId })) throw error;
    return withSkipped({ report: progress.current, tenantId: params.tenantId });
  }
}

/** One tenant's rows from `afterKey` on, a page at a time, saving after each page. */
async function sweepTenantPages<Row extends StoredErrorRow>({
  sweep: { rows, redact, findErasedTraceIds, dryRun, signal, save },
  tenantId,
  afterKey,
  report,
  progress,
}: {
  sweep: Sweep<Row>;
  tenantId: string;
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
      afterKey: cursor,
      limit: ROW_PAGE,
    });
    if (page.length === 0) return current;
    const changed = page.map(redact).filter((row, index) => !isSameRow(row, page[index]!));
    let written = changed.length;
    let firstStaleKey: string | null = null;
    let kept: string[] = [];
    if (!dryRun && changed.length > 0) {
      const checkRows = changed.map(({ key, traceIds }) => ({ key, traceIds: [...traceIds] }));
      const rewrite = await rewritePage({
        sweep: { rows, signal, save },
        tenantId,
        changed,
        checkRows,
        progress,
        before: current,
      });
      firstStaleKey = rewrite.firstStaleKey;
      kept = rewrite.kept;
      const afterPage = {
        ...current,
        inTenant: { tenantId, afterKey: nextCursor({ page, cursor, staleKey: firstStaleKey }) },
        rowsSeen: current.rowsSeen + page.length,
        ...withKept({ report: current, tenantId, keys: kept }),
      };
      const pending = { tenantId, rows: checkRows, writtenKeys: [...rewrite.written] };
      progress.current = { ...afterPage, pendingErasureCheck: pending };
      written = await checkErasures({
        sweep: { rows, findErasedTraceIds, save },
        pending,
        afterPage,
      });
    }
    rereads = firstStaleKey !== null && firstStaleKey === lastStaleKey ? rereads + 1 : 1;
    lastStaleKey = firstStaleKey;
    cursor = nextCursor({ page, cursor, staleKey: firstStaleKey });
    current = {
      ...current,
      inTenant: { tenantId, afterKey: cursor },
      rowsSeen: current.rowsSeen + page.length,
      rowsRewritten: current.rowsRewritten + written,
      ...withKept({ report: current, tenantId, keys: kept }),
    };
    progress.current = current;
    if (!dryRun) await save(current);
    if (firstStaleKey !== null && rereads > STALE_REREADS) {
      throw new StoredErrorRowKeptChangingError({ tenantId, key: firstStaleKey });
    }
  }
}

const MAX_KEPT_ROWS = 100;

/** Adds the rows kept on one page to the count, and their keys up to `MAX_KEPT_ROWS`. */
function withKept({
  report,
  tenantId,
  keys,
}: {
  report: StoredErrorRedactionReport;
  tenantId: string;
  keys: string[];
}): Pick<StoredErrorRedactionReport, "rowsKept" | "keptRows"> {
  const named = keys.map((key) => ({ tenantId, key }));
  return {
    rowsKept: report.rowsKept + keys.length,
    keptRows: [...report.keptRows, ...named].slice(0, MAX_KEPT_ROWS),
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
    const written = await checkErasures({ sweep, pending, afterPage: report });
    return { ...report, rowsRewritten: report.rowsRewritten + written, pendingErasureCheck: null };
  } catch (error) {
    if (!isUnroutableTenant({ error, tenantId: pending.tenantId })) throw error;
    return {
      ...withSkipped({
        report: { ...report, pendingErasureCheck: pending },
        tenantId: pending.tenantId,
      }),
      afterTenantId: pending.tenantId,
      inTenant: null,
      tenants: report.tenants + 1,
    };
  }
}

/** Retries the erasure checks of tenants no route reached; those still unroutable stay. */
async function retryUnroutableErasureChecks<Row extends StoredErrorRow>({
  sweep: { rows, findErasedTraceIds },
  report,
}: {
  sweep: Sweep<Row>;
  report: StoredErrorRedactionReport;
}): Promise<StoredErrorRedactionReport> {
  const still: StoredErrorRedactionReport["unroutableErasureChecks"] = [];
  let rowsRewritten = report.rowsRewritten;
  for (const check of report.unroutableErasureChecks) {
    try {
      const erased = await eraseCopiesOfErasedTraces({
        rows,
        tenantId: check.tenantId,
        changed: check.rows,
        findErasedTraceIds,
      });
      rowsRewritten += check.writtenKeys.filter((key) => !erased.has(key)).length;
    } catch (error) {
      if (!isUnroutableTenant({ error, tenantId: check.tenantId })) throw error;
      still.push(check);
    }
  }
  return { ...report, rowsRewritten, unroutableErasureChecks: still };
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
 * Rewrites every stored row whose error text `redact` changes, tenant by tenant, saving after each
 * page. Counts only rows written; a dry run counts what it would rewrite and saves nothing.
 * Run twice, it rewrites nothing.
 */
export async function redactStoredErrorTexts<Row extends StoredErrorRow>({
  resumeFrom,
  ...sweep
}: Sweep<Row> & { resumeFrom: unknown }): Promise<StoredErrorRedactionReport> {
  const resumed = storedErrorRedactionReportSchema.safeParse(resumeFrom);
  let report = resumed.success ? resumed.data : EMPTY_REPORT;

  if (!sweep.dryRun) report = await runLeftErasureChecks({ sweep, report });

  if (report.inTenant !== null) {
    const { tenantId, afterKey } = report.inTenant;
    report = await sweepTenant({ sweep, tenantId, afterKey, report });
    report = { ...report, afterTenantId: tenantId, inTenant: null, tenants: report.tenants + 1 };
    if (!sweep.dryRun) await sweep.save(report);
  }
  for (;;) {
    const tenants = await sweep.rows.findTenantsWithSecretShapedErrors({
      afterTenantId: report.afterTenantId,
      limit: TENANT_PAGE,
    });
    if (tenants.length === 0) return finished({ report, dryRun: sweep.dryRun });
    for (const tenantId of tenants) {
      report = await sweepTenant({ sweep, tenantId, afterKey: "", report });
      report = { ...report, afterTenantId: tenantId, inTenant: null, tenants: report.tenants + 1 };
      if (!sweep.dryRun) await sweep.save(report);
    }
  }
}

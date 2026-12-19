import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * Where a sweep over stored error texts stopped: the last tenant it finished, and the tenant and
 * row key it was inside of when it saved last. Counts add up across runs.
 */
const storedErrorRedactionReportSchemaDefinition = z.object({
  afterTenantId: z.string(),
  inTenant: z.object({ tenantId: z.string(), afterKey: z.string() }).nullable(),
  tenants: z.number(),
  rowsSeen: z.number(),
  rowsRewritten: z.number(),
});
export interface StoredErrorRedactionReportSchema extends Named<
  typeof storedErrorRedactionReportSchemaDefinition
> {}
export const storedErrorRedactionReportSchema: StoredErrorRedactionReportSchema =
  storedErrorRedactionReportSchemaDefinition;
export type StoredErrorRedactionReport = z.infer<typeof storedErrorRedactionReportSchema>;

/** The stored rows a sweep walks: one owner's table, its tenants in order, each tenant's rows. */
export interface StoredErrorRows<Row extends { key: string }> {
  findTenantsWithSecretShapedErrors(params: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]>;
  findRowsWithSecretShapedErrors(params: {
    tenantId: string;
    afterKey: string;
    limit: number;
  }): Promise<Row[]>;
  /** Writes the row's texts in place at the version read (see `StoredErrorRewrite`). */
  rewriteErrorTexts(params: {
    tenantId: string;
    row: Row;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite>;
}

/**
 * What a rewrite did: wrote the texts into the version read; or found that version replaced by a
 * newer one or gone (read the row again).
 */
export type StoredErrorRewrite = "written" | "replaced";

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
};

interface Sweep<Row extends { key: string }> {
  rows: StoredErrorRows<Row>;
  /** The row with its error texts redacted; equal to it when none held a key. */
  redact: (row: Row) => Row;
  dryRun: boolean;
  signal: AbortSignal;
  save: (report: StoredErrorRedactionReport) => Promise<void>;
}

const isSameRow = <Row>(left: Row, right: Row): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** Writes each changed row; counts those written and names the first a newer version replaced. */
async function rewriteAll<Row extends { key: string }>({
  rows,
  tenantId,
  changed,
  signal,
}: {
  rows: StoredErrorRows<Row>;
  tenantId: string;
  changed: Row[];
  signal: AbortSignal;
}): Promise<{ written: number; firstStaleKey: string | null }> {
  let written = 0;
  let firstStaleKey: string | null = null;
  for (const row of changed) {
    signal.throwIfAborted();
    const outcome = await rows.rewriteErrorTexts({ tenantId, row, signal });
    if (outcome === "written") written += 1;
    if (outcome === "replaced") firstStaleKey ??= row.key;
  }
  return { written, firstStaleKey };
}

/** Where the next page starts: just before a replaced row, so its newest version is read again. */
function nextCursor<Row extends { key: string }>({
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

/** One tenant's rows from `afterKey` on, a page at a time, saving after each page. */
async function sweepTenant<Row extends { key: string }>({
  sweep: { rows, redact, dryRun, signal, save },
  tenantId,
  afterKey,
  report,
}: {
  sweep: Sweep<Row>;
  tenantId: string;
  afterKey: string;
  report: StoredErrorRedactionReport;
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
    const { written, firstStaleKey } = dryRun
      ? { written: changed.length, firstStaleKey: null }
      : await rewriteAll({ rows, tenantId, changed, signal });
    rereads = firstStaleKey !== null && firstStaleKey === lastStaleKey ? rereads + 1 : 1;
    lastStaleKey = firstStaleKey;
    cursor = nextCursor({ page, cursor, staleKey: firstStaleKey });
    current = {
      ...current,
      inTenant: { tenantId, afterKey: cursor },
      rowsSeen: current.rowsSeen + page.length,
      rowsRewritten: current.rowsRewritten + written,
    };
    if (!dryRun) await save(current);
    if (firstStaleKey !== null && rereads > STALE_REREADS) {
      throw new StoredErrorRowKeptChangingError({ tenantId, key: firstStaleKey });
    }
  }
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
 * Rewrites every stored row whose error text `redact` changes, tenant by tenant, saving after each
 * page. Counts only rows written; a dry run counts what it would rewrite and saves nothing.
 * Run twice, it rewrites nothing.
 */
export async function redactStoredErrorTexts<Row extends { key: string }>({
  resumeFrom,
  ...sweep
}: Sweep<Row> & { resumeFrom: unknown }): Promise<StoredErrorRedactionReport> {
  const resumed = storedErrorRedactionReportSchema.safeParse(resumeFrom);
  let report = resumed.success ? resumed.data : EMPTY_REPORT;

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
    if (tenants.length === 0) return report;
    for (const tenantId of tenants) {
      report = await sweepTenant({ sweep, tenantId, afterKey: "", report });
      report = { ...report, afterTenantId: tenantId, inTenant: null, tenants: report.tenants + 1 };
      if (!sweep.dryRun) await sweep.save(report);
    }
  }
}

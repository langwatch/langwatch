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
  /** Writes the row's texts as a new version; false when a newer version replaced the one read. */
  rewriteErrorTexts(params: { tenantId: string; row: Row }): Promise<boolean>;
}

const TENANT_PAGE = 100;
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

/** Writes each changed row; counts only those no newer version had replaced. */
async function rewriteAll<Row extends { key: string }>({
  rows,
  tenantId,
  changed,
}: {
  rows: StoredErrorRows<Row>;
  tenantId: string;
  changed: Row[];
}): Promise<number> {
  let written = 0;
  for (const row of changed) {
    if (await rows.rewriteErrorTexts({ tenantId, row })) written += 1;
  }
  return written;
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
  for (;;) {
    signal.throwIfAborted();
    const page = await rows.findRowsWithSecretShapedErrors({
      tenantId,
      afterKey: cursor,
      limit: ROW_PAGE,
    });
    if (page.length === 0) return current;
    const changed = page.map(redact).filter((row, index) => !isSameRow(row, page[index]!));
    const rewritten = dryRun ? changed.length : await rewriteAll({ rows, tenantId, changed });
    cursor = page.at(-1)!.key;
    current = {
      ...current,
      inTenant: { tenantId, afterKey: cursor },
      rowsSeen: current.rowsSeen + page.length,
      rowsRewritten: current.rowsRewritten + rewritten,
    };
    if (!dryRun) await save(current);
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

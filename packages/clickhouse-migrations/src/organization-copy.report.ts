/**
 * What an organization copy reports for each table, and how it reaches the shared server. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { TableCopyPlan } from "./organization-copy.plan.ts";

/** How the server that runs the copy reaches the other one over the native protocol. */
export interface CopySourceAccess {
  /** `host:port` of the other server's native port, as the one that runs the copy resolves it. */
  readonly address: string;
  /** `remoteSecure()` over TLS, or `remote()` in the clear. */
  readonly secure: boolean;
  readonly user: string;
  readonly password: string;
}

/** Rows written in `[since, until)`, by each table's write-time column. */
export interface CopyWindow {
  readonly since?: string | undefined;
  readonly until?: string | undefined;
}

export type TableCopyVerdict =
  | "planned"
  | "skipped"
  | "refused"
  | "match"
  | "target has more"
  | "target has fewer"
  | "not compared";

export interface TableCopyReport {
  readonly plan: TableCopyPlan;
  readonly sourceRows: number | null;
  readonly targetRowsBefore: number | null;
  readonly targetRowsAfter: number | null;
  readonly verdict: TableCopyVerdict;
  readonly note: string | null;
}

export interface OrganizationCopyReport {
  readonly dryRun: boolean;
  readonly tables: readonly TableCopyReport[];
  /** Why nothing was written; empty when the copy ran or would run. */
  readonly refusals: readonly string[];
  /**
   * Copied tables whose target holds fewer rows than the source after the copy. Without --until
   * that includes rows written since the copy began, which a delta copy with --since takes.
   */
  readonly shortfalls: readonly string[];
}

export function verdictOf({
  sourceRows,
  targetRowsAfter,
}: {
  sourceRows: number;
  targetRowsAfter: number;
}): TableCopyVerdict {
  if (targetRowsAfter === sourceRows) return "match";
  return targetRowsAfter > sourceRows ? "target has more" : "target has fewer";
}

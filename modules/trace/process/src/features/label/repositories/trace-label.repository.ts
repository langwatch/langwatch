import type { TraceLabelRow } from "../rules/trace-label.rules.ts";

/** Trace's platform labels (`trace_labels`): rows per trace, label and source. */
export abstract class TraceLabelRepository {
  /** Writes the rows of one tenant, kept `retentionDays`; a row's version is its `updatedAt`. */
  abstract insertRows(params: {
    tenantId: string;
    rows: readonly TraceLabelRow[];
    retentionDays: number;
  }): Promise<void>;

  /** Every stored row of one trace, any version. */
  abstract findRows(params: { tenantId: string; traceId: string }): Promise<TraceLabelRow[]>;
}

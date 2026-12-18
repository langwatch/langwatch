import { TraceLabelRepository } from "../../features/label/repositories/trace-label.repository.ts";
import type { TraceLabelRow } from "../../features/label/rules/trace-label.rules.ts";

/** `trace_labels` over an in-process list of rows. */
export class MemoryTraceLabelRepository extends TraceLabelRepository {
  readonly rows: TraceLabelRow[] = [];
  /** The retention each insert stamped, in write order. */
  readonly retentionDaysWritten: number[] = [];

  static create(): MemoryTraceLabelRepository {
    return new MemoryTraceLabelRepository();
  }

  async insertRows({
    rows,
    retentionDays,
  }: {
    tenantId: string;
    rows: readonly TraceLabelRow[];
    retentionDays: number;
  }): Promise<void> {
    this.rows.push(...rows.map((row) => ({ ...row, retentionDays })));
    this.retentionDaysWritten.push(retentionDays);
  }

  async findRows({
    tenantId,
    traceId,
  }: {
    tenantId: string;
    traceId: string;
  }): Promise<TraceLabelRow[]> {
    return this.rows.filter((row) => row.tenantId === tenantId && row.traceId === traceId);
  }
}

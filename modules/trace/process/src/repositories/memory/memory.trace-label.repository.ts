import { TraceLabelRepository } from "../../features/label/repositories/trace-label.repository.ts";
import type { TraceLabelRow } from "../../features/label/rules/trace-label.rules.ts";

/** `trace_labels` over an in-process list of rows. */
export class MemoryTraceLabelRepository extends TraceLabelRepository {
  readonly rows: TraceLabelRow[] = [];

  static create(): MemoryTraceLabelRepository {
    return new MemoryTraceLabelRepository();
  }

  async insertRows({ rows }: { tenantId: string; rows: readonly TraceLabelRow[] }): Promise<void> {
    this.rows.push(...rows);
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

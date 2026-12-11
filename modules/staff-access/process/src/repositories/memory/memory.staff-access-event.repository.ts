import { type Instant, Temporal } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessEventRow,
} from "../staff-access.repository.ts";

export class MemoryStaffAccessEventRepository implements StaffAccessEventRepository {
  readonly #rows = new Map<string, StaffAccessEventRow>();
  /** A test turns this on to prove a failed trail write refuses the request. */
  refuseWrites = false;

  static create(): MemoryStaffAccessEventRepository {
    return new MemoryStaffAccessEventRepository();
  }

  async create(row: StaffAccessEventRow): Promise<void> {
    if (this.refuseWrites) throw new Error("the trail store refused the write");
    this.#rows.set(row.id, row);
  }

  async finish(input: {
    id: string;
    status: number;
    errorCode: string | null;
    durationMs: number;
    rowCount?: number;
    projectId?: string;
  }): Promise<void> {
    const row = this.#rows.get(input.id);
    if (!row) return;
    this.#rows.set(input.id, {
      ...row,
      status: input.status,
      errorCode: input.errorCode,
      durationMs: input.durationMs,
      ...(input.rowCount === undefined ? {} : { rowCount: input.rowCount }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    });
  }

  async findByRequest({ requestId }: { requestId: string }): Promise<StaffAccessEventRow[]> {
    return [...this.#rows.values()].filter((row) => row.requestId === requestId);
  }

  async findUnfinished(input: {
    requestId: string;
    functionNames: readonly string[];
    since: Instant;
  }): Promise<StaffAccessEventRow[]> {
    const rows = await this.findByRequest(input);
    return rows.filter(
      (row) =>
        row.status === null &&
        input.functionNames.includes(row.functionName ?? "") &&
        Temporal.Instant.compare(row.at, input.since) >= 0,
    );
  }

  /** One write at a time in memory: the check and the write run with no await between them. */
  async createWithinCap({
    row,
    since,
    cap,
  }: {
    row: StaffAccessEventRow;
    since: Instant;
    cap: number;
  }): Promise<boolean> {
    if (this.refuseWrites) throw new Error("the trail store refused the write");
    const named = [...this.#rows.values()]
      .filter(
        (event) =>
          event.requestId === row.requestId &&
          event.operation === row.operation &&
          Temporal.Instant.compare(event.at, since) >= 0,
      )
      .reduce((sum, event) => sum + (event.rowCount ?? 0), 0);
    if (named + (row.rowCount ?? 0) > cap) return false;
    this.#rows.set(row.id, row);
    return true;
  }
}

import type { EvaluationCostRecord } from "@langwatch/evaluation-contract";
import { nowEpochMs } from "@langwatch/time";

import {
  EvaluationCostAlreadyRecordedError,
  type EvaluationCostReference,
  type EvaluationCostRepository,
  type EvaluationCostRow,
  type EvaluationMonitorSpend,
  type MonitorSpendWindow,
} from "../evaluation-cost.repository.ts";

/** The same ledger over a map, refusing a taken id the way the table does. */
export class MemoryEvaluationCostRepository implements EvaluationCostRepository {
  readonly #rows = new Map<string, EvaluationCostRow & { createdAt: number }>();
  readonly #entries = new Map<string, EvaluationCostRecord>();

  private constructor() {}

  static create(): MemoryEvaluationCostRepository {
    return new MemoryEvaluationCostRepository();
  }

  async create(input: EvaluationCostRow): Promise<void> {
    if (this.#taken(input.id)) throw new EvaluationCostAlreadyRecordedError(input.id);

    this.#rows.set(input.id, { ...input, createdAt: nowEpochMs() });
  }

  async createEntry(input: EvaluationCostRecord): Promise<void> {
    if (this.#taken(input.id)) throw new EvaluationCostAlreadyRecordedError(input.id);

    this.#entries.set(input.id, input);
  }

  async findById(input: {
    id: string;
    projectId: string;
  }): Promise<EvaluationCostReference | undefined> {
    const row = this.#rows.get(input.id) ?? this.#entries.get(input.id);

    return row && row.projectId === input.projectId ? { id: row.id } : undefined;
  }

  #taken(id: string): boolean {
    return this.#rows.has(id) || this.#entries.has(id);
  }

  async findMonitorSpend(input: MonitorSpendWindow): Promise<EvaluationMonitorSpend> {
    const rows = this.#spending(input);
    return {
      amount: rows.reduce((total, row) => total + row.amount, 0),
      calls: rows.length,
      spendIds: rows.map((row) => row.id),
    };
  }

  #spending(input: MonitorSpendWindow): (EvaluationCostRow & { createdAt: number })[] {
    return [...this.#rows.values()].filter(
      (row) =>
        row.projectId === input.projectId &&
        row.evaluatorId === input.monitorId &&
        !row.isGuardrail &&
        row.amount > 0 &&
        row.capDay === input.capDay &&
        row.createdAt >= input.from &&
        row.createdAt < input.to,
    );
  }
}

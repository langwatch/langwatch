import type { EvaluationCostRecord } from "@langwatch/evaluation-contract";
import { nowEpochMs } from "@langwatch/time";

import {
  EvaluationCostAlreadyRecordedError,
  type EvaluationCostReference,
  type EvaluationCostRepository,
  type EvaluationCostRow,
  type EvaluationMonitorSpend,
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

  async sumMonitorSpend(input: {
    projectId: string;
    monitorId: string;
    capDay: string;
    from: number;
    to: number;
  }): Promise<EvaluationMonitorSpend> {
    let amount = 0;
    let calls = 0;
    for (const row of this.#rows.values()) {
      const inWindow = row.createdAt >= input.from && row.createdAt < input.to;
      if (row.projectId !== input.projectId || row.evaluatorId !== input.monitorId) continue;
      if (row.isGuardrail || !inWindow || row.amount <= 0) continue;
      if (row.capDay !== input.capDay) continue;
      amount += row.amount;
      calls += 1;
    }
    return { amount, calls };
  }
}

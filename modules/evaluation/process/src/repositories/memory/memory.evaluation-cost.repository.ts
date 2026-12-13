import type { EvaluationCostRecord } from "@langwatch/evaluation-contract";
import { nowEpochMs } from "@langwatch/time";

import {
  EvaluationCostAlreadyRecordedError,
  type EvaluationCostReference,
  type EvaluationCostRepository,
  type EvaluationCostRow,
  type EvaluationMonitorSpend,
} from "../evaluation-cost.repository.ts";

type MonitorSpendWindow = Readonly<{
  projectId: string;
  monitorId: string;
  capDay: string;
  from: number;
  to: number;
}>;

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
    for (const row of this.#spending(input)) {
      amount += row.amount;
      calls += 1;
    }
    return { amount, calls };
  }

  async findMonitorSpendIds(input: MonitorSpendWindow): Promise<string[]> {
    return this.#spending(input).map((row) => row.id);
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

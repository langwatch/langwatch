import type { EvaluationCostRecord } from "@langwatch/evaluation-contract";

/**
 * The cost ledger one evaluation run writes into: one row per run, keyed by the
 * run's own idempotency key so a redelivery reuses the row it already wrote.
 */

/** One billable evaluation run, as the ledger stores it. */
export type EvaluationCostRow = Readonly<{
  id: string;
  projectId: string;
  isGuardrail: boolean;
  evaluatorName: string;
  evaluatorId: string;
  traceId: string;
  amount: number;
  currency: string;
  /** The UTC day the run's daily cap counts it toward, fixed when the run starts (ADR-241). */
  capDay?: string;
}>;

/** What one monitor's runs cost in a window, how many runs spent, and their cost ids. */
export type EvaluationMonitorSpend = Readonly<{
  amount: number;
  calls: number;
  spendIds: string[];
}>;

/** One monitor's online runs that count toward `capDay`, written in `[from, to)` (epoch ms). */
export type MonitorSpendWindow = Readonly<{
  projectId: string;
  monitorId: string;
  capDay: string;
  from: number;
  to: number;
}>;

/** The row a caller reads back, which is only ever its id. */
export type EvaluationCostReference = Readonly<{ id: string }>;

/**
 * The ledger already holds this id. Not a customer-facing refusal: the caller's
 * answer is to read the row that is there, which is what the service does.
 */
export class EvaluationCostAlreadyRecordedError extends Error {
  constructor(readonly costId: string) {
    super(`Evaluation cost ${costId} is already recorded.`);
    this.name = "EvaluationCostAlreadyRecordedError";
  }
}

export interface EvaluationCostRepository {
  /** Writes one row, refusing with {@link EvaluationCostAlreadyRecordedError}. */
  create(input: EvaluationCostRow): Promise<void>;
  /** Writes one ledger entry exactly as the caller shaped it (the public evaluate doors). */
  createEntry(input: EvaluationCostRecord): Promise<void>;
  findById(input: { id: string; projectId: string }): Promise<EvaluationCostReference | undefined>;
  /** The runs of the window as one read, so the total and the ids always agree. */
  findMonitorSpend(input: MonitorSpendWindow): Promise<EvaluationMonitorSpend>;
}

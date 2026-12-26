/**
 * What a member did under Test it. The first save of a new evaluator opens the evaluator's own
 * page, so the work is handed to it here; it stays in memory, out of the address and storage.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import type { JudgeTestAnswers, JudgeTestRow, RowEdits } from "./judge-test-rows.ts";

/** What the member changed on one source's rows: cells, and rows of their own under it. */
export type SourceEdits = Readonly<{ edits: RowEdits; added: readonly JudgeTestRow[] }>;

export type JudgeTestWork = Readonly<{
  /** The source picked; absent until one is. */
  source?: string | undefined;
  edits: Readonly<Record<string, SourceEdits>>;
  /** How many rows were added, which names the next one. */
  addedCount: number;
  answers: JudgeTestAnswers;
  /** The member's own query over their traces, which no save writes. */
  query?: Readonly<{ statement: string; level: string }> | undefined;
}>;

export const NO_TEST_WORK: JudgeTestWork = { edits: {}, addedCount: 0, answers: {} };

let handed: Readonly<{ evaluatorId: string; work: JudgeTestWork }> | undefined;

export function handTestWork(next: { evaluatorId: string; work: JudgeTestWork }): void {
  handed = next;
}

/** The work handed to the evaluator's page; none when it was opened any other way. */
export function handedTestWorkOf(evaluatorId: string | undefined): JudgeTestWork {
  return handed && handed.evaluatorId === evaluatorId ? handed.work : NO_TEST_WORK;
}

export function forgetTestWorkOf(evaluatorId: string): void {
  if (handed?.evaluatorId === evaluatorId) handed = undefined;
}

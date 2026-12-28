/**
 * What one result row cost: its target's call plus every evaluator that judged it, so a row whose
 * target reported no cost still shows what its evaluations cost. Spec:
 * modules/experiment/specs/experiment-row-cost.feature
 */

/** The parts of a target cell the row cost reads. */
export type RowCostCell = Readonly<{
  cost: number | null;
  evaluatorResults: readonly { cost?: number | null }[];
}>;

export type RowCost = Readonly<{
  total: number;
  target: number | null;
  evaluations: number | null;
}>;

/** Null when neither the target nor any evaluator reported a cost: unknown, never 0. */
export function rowCostOf(cell: RowCostCell): RowCost | null {
  const evaluatorCosts = cell.evaluatorResults
    .map((result) => result.cost)
    .filter((cost): cost is number => typeof cost === "number" && Number.isFinite(cost));
  const evaluations =
    evaluatorCosts.length > 0 ? evaluatorCosts.reduce((sum, cost) => sum + cost, 0) : null;
  if (cell.cost === null && evaluations === null) return null;
  return { total: (cell.cost ?? 0) + (evaluations ?? 0), target: cell.cost, evaluations };
}

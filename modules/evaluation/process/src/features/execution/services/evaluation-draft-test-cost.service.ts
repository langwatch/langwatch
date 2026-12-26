/** A priced call in an online evaluation test, as its EVALUATION_TEST cost row (ADR-244). */
import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

import type { EvaluationCostService } from "./evaluation-cost.service.ts";

const logger = createLogger("langwatch:evaluation:draft-test");

const COST_ID_RESOURCE = "evaluationtest";

/** What a call judged, as its cost row names it: a dataset's row, a typed row or a trace. */
function judgedItemOf({
  traceId,
  row,
}: {
  traceId: string;
  row: Readonly<{ datasetId?: string; rowId: string }> | undefined;
}): Record<string, string> {
  if (row === undefined) return { trace_id: traceId };
  if (row.datasetId === undefined) return { row_id: row.rowId };
  return { dataset_id: row.datasetId, dataset_row_id: row.rowId };
}

/** The call's cost row; one that cannot be written is logged, and the verdict still answers. */
export async function recordDraftTestCost({
  costs,
  projectId,
  draft,
  userId,
  traceId,
  row,
  costId = generate(COST_ID_RESOURCE).toString(),
  result,
}: {
  costs: Pick<EvaluationCostService, "recordEntry">;
  projectId: string;
  draft: Pick<OnlineEvaluationTestInput["draft"], "evaluatorType">;
  userId: string;
  traceId: string;
  /** A row judged in place of a trace, named on the cost row; a typed one has no dataset. */
  row?: Readonly<{ datasetId?: string; rowId: string }>;
  /** A background run's own id for the row, which the ledger holds once. */
  costId?: string;
  result: SingleEvaluationResult;
}): Promise<void> {
  const cost = result.status === "error" ? null : result.cost;
  if (!cost || !(cost.amount > 0)) return;
  try {
    await costs.recordEntry({
      id: costId,
      projectId,
      costType: "EVALUATION_TEST",
      costName: draft.evaluatorType,
      referenceType: "PROJECT",
      referenceId: projectId,
      amount: cost.amount,
      currency: cost.currency,
      extraInfo: { ...judgedItemOf({ traceId, row }), user_id: userId },
    });
  } catch (error) {
    logger.error(
      { projectId, traceId, error: error instanceof Error ? error.message : String(error) },
      "An online evaluation test's cost row could not be written",
    );
  }
}

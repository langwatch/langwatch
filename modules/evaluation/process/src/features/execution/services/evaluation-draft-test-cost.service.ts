/** A priced call in an online evaluation test, as its EVALUATION_TEST cost row (ADR-244). */
import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

import type { EvaluationCostService } from "./evaluation-cost.service.ts";

const logger = createLogger("langwatch:evaluation:draft-test");

const COST_ID_RESOURCE = "evaluationtest";

/** The call's cost row; one that cannot be written is logged, and the verdict still answers. */
export async function recordDraftTestCost({
  costs,
  projectId,
  draft,
  userId,
  traceId,
  datasetRow,
  costId = generate(COST_ID_RESOURCE).toString(),
  result,
}: {
  costs: Pick<EvaluationCostService, "recordEntry">;
  projectId: string;
  draft: OnlineEvaluationTestInput["draft"];
  userId: string;
  traceId: string;
  /** A backtest's dataset row, named on the cost row in place of a trace. */
  datasetRow?: Readonly<{ datasetId: string; rowId: string }>;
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
      extraInfo: datasetRow
        ? { dataset_id: datasetRow.datasetId, dataset_row_id: datasetRow.rowId, user_id: userId }
        : { trace_id: traceId, user_id: userId },
    });
  } catch (error) {
    logger.error(
      { projectId, traceId, error: error instanceof Error ? error.message : String(error) },
      "An online evaluation test's cost row could not be written",
    );
  }
}

import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";

import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import type {
  EvaluationExecutionCommand,
  EvaluationExecutionService,
} from "./evaluation-execution.service.ts";

const logger = createLogger("langwatch:evaluation:execution-receipt");

/**
 * Runs the evaluator and writes its cost row, with the cost — and only the cost — protected
 * against a redelivery.
 */
export class EvaluationExecutionReceiptService {
  static create(input: {
    execution: Pick<EvaluationExecutionService, "execute">;
    costs: Pick<EvaluationCostService, "recordCost">;
  }): EvaluationExecutionReceiptService {
    return new EvaluationExecutionReceiptService(input.execution, input.costs);
  }

  private constructor(
    private readonly execution: Pick<EvaluationExecutionService, "execute">,
    private readonly costs: Pick<EvaluationCostService, "recordCost">,
  ) {}

  async execute(input: {
    tenantId: string;
    evaluationId: string;
    operationKey: string;
    command: EvaluationExecutionCommand;
    cost: {
      isGuardrail: boolean;
      evaluatorName: string;
      evaluatorId: string;
      traceId: string;
      capDay?: string;
    };
  }): Promise<{ result: EvaluationExecutionResult; costId: string | null }> {
    const result = await this.execution.execute(input.command);
    const costId = await this.tryRecordCost(input, result);

    return { result, costId };
  }

  private async tryRecordCost(
    input: {
      tenantId: string;
      operationKey: string;
      cost: {
        isGuardrail: boolean;
        evaluatorName: string;
        evaluatorId: string;
        traceId: string;
        capDay?: string;
      };
    },
    result: EvaluationExecutionResult,
  ): Promise<string | null> {
    if (!result.cost) return null;

    try {
      return await this.costs.recordCost({
        projectId: input.tenantId,
        isGuardrail: input.cost.isGuardrail,
        evaluatorName: input.cost.evaluatorName,
        evaluatorId: input.cost.evaluatorId,
        traceId: input.cost.traceId,
        idempotencyKey: input.operationKey,
        amount: result.cost.amount,
        currency: result.cost.currency,
        capDay: input.cost.capDay,
      });
    } catch (error) {
      // A cost row that could not be written must not lose the evaluation the
      // customer already paid the provider for. The run is reported; the spend
      // is reported as unattributed and logged here.
      logger.error(
        {
          tenantId: input.tenantId,
          evaluatorId: input.cost.evaluatorId,
          traceId: input.cost.traceId,
          error: error instanceof Error ? error.message : String(error),
        },
        "Evaluation cost row could not be written",
      );

      return null;
    }
  }
}

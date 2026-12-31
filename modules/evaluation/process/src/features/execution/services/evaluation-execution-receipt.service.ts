import {
  type EvaluationCost,
  type EvaluationExecutionResult,
  paidBeforeFailureOf,
} from "@langwatch/evaluation-contract";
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
    /** Which attempt this is: one that failed after it paid has a cost row of its own. */
    attempt: number;
    command: EvaluationExecutionCommand;
    cost: {
      isGuardrail: boolean;
      evaluatorName: string;
      evaluatorId: string;
      traceId: string;
      capDay?: string;
    };
  }): Promise<{ result: EvaluationExecutionResult; costId: string | null }> {
    try {
      const result = await this.execution.execute(input.command);
      return { result, costId: await this.tryRecordCost(input, result.cost) };
    } catch (error) {
      const { cost } = paidBeforeFailureOf(error);
      const operationKey = `${input.operationKey}:attempt-${String(input.attempt)}`;
      await this.tryRecordCost({ ...input, operationKey }, cost);
      throw error;
    }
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
    cost: EvaluationCost | undefined,
  ): Promise<string | null> {
    if (!cost) return null;

    try {
      return await this.costs.recordCost({
        projectId: input.tenantId,
        isGuardrail: input.cost.isGuardrail,
        evaluatorName: input.cost.evaluatorName,
        evaluatorId: input.cost.evaluatorId,
        traceId: input.cost.traceId,
        idempotencyKey: input.operationKey,
        amount: cost.amount,
        currency: cost.currency,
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
          error,
        },
        "Evaluation cost row could not be written",
      );

      return null;
    }
  }
}

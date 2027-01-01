import {
  passesEvaluatorDataThrough,
  type EvaluationCostRecord,
  type EvaluationSlugMatch,
  type GuardrailCheckInput,
  type GuardrailCheckOutcome,
  type RunEvaluatorInput,
} from "@langwatch/evaluation-contract";
import {
  evaluatorFailureLogFieldsOf,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

import { billedCostOf } from "../../../rules/evaluation-execution-result.rules.ts";
import {
  codeGotNoTurn,
  exactCheckGotNoAnswer,
  exactCheckTimedOut,
} from "../../../rules/evaluation-guardrail.rules.ts";
import { guardrailMappedVariablesOf } from "../../../rules/guardrail-mapped-variables.rules.ts";
import { untilAborted } from "./evaluation-until-aborted.service.ts";

const logger = createLogger("langwatch:evaluation:guardrail-check");

/** Mirrors evaluations-legacy.rest.ts, so guardrail costs share the ledger's id prefix. */
const COST_KSUID_PREFIX = "cost";
const DEADLINE_PASSED = Symbol("guardrail deadline passed");
/** Nothing is wrong with the call, so a caller refused for it is told to send it again. */
const NO_ANSWER: GuardrailCheckOutcome = { status: "stopped", by: "deadline" };

type GuardrailRunner = {
  runEvaluation(input: RunEvaluatorInput): Promise<SingleEvaluationResult>;
};
type GuardrailCostLedger = {
  recordCost(input: EvaluationCostRecord): Promise<EvaluationSlugMatch>;
};

/**
 * Runs one guardrail's evaluator under the caller's signal and its own deadline, answering by
 * then even when the evaluator ignores the abort. The cost is recorded after the result, outside
 * the cancellation, so reporting never delays the verdict.
 */
export class EvaluationGuardrailCheckService {
  private constructor(
    private readonly runner: GuardrailRunner,
    private readonly ledger: GuardrailCostLedger,
  ) {}

  static create(input: {
    runner: GuardrailRunner;
    ledger: GuardrailCostLedger;
  }): EvaluationGuardrailCheckService {
    return new EvaluationGuardrailCheckService(input.runner, input.ledger);
  }

  async check(input: GuardrailCheckInput): Promise<GuardrailCheckOutcome> {
    const deadline = new AbortController();
    const timer =
      input.deadlineMs === undefined
        ? undefined
        : setTimeout(() => deadline.abort(DEADLINE_PASSED), input.deadlineMs);
    const signal = input.signal
      ? AbortSignal.any([deadline.signal, input.signal])
      : deadline.signal;
    const stopped = (): GuardrailCheckOutcome => ({
      status: "stopped",
      by: signal.reason === DEADLINE_PASSED ? "deadline" : "cancelled",
    });

    try {
      if (signal.aborted) return stopped();
      const result = await untilAborted({
        signal,
        work: this.runner.runEvaluation({
          projectId: input.projectId,
          evaluatorType: input.evaluatorType,
          data: guardrailDataOf(input),
          settings: input.settings,
          ...(input.workflowId ? { workflowId: input.workflowId } : {}),
          ...(input.evaluatorId ? { evaluatorId: input.evaluatorId } : {}),
          ...(input.piiDatedAt === undefined ? {} : { piiDatedAt: input.piiDatedAt }),
          ...(typeof input.evaluatorVersion === "number"
            ? { evaluatorVersion: input.evaluatorVersion }
            : {}),
          signal,
          ...(input.deadlineMs === undefined ? {} : { answerWithinMs: input.deadlineMs }),
          guardrailDirection: input.direction,
          onlineEvaluation: { id: input.guardrail.monitorId, name: input.guardrail.name },
          verdictEngine: input.verdictEngine,
        }),
      });
      return this.outcomeOf({ input, result });
    } catch (error) {
      if (signal.aborted) return stopped();
      if (!exactCheckGotNoAnswer({ evaluatorType: input.evaluatorType, error })) throw error;
      logger.warn(
        {
          ...evaluatorFailureLogFieldsOf({
            error,
            projectId: input.projectId,
            evaluatorId: input.evaluatorId ?? undefined,
            evaluatorType: input.evaluatorType,
            engine: { kind: "code" },
          }),
          guardrailId: input.guardrail.id,
        },
        "guardrail check got no answer from the code engine",
      );
      return NO_ANSWER;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The result, or no answer from code that never started or ran out of time (ADR-287). */
  private outcomeOf({
    input,
    result,
  }: {
    input: GuardrailCheckInput;
    result: SingleEvaluationResult;
  }): GuardrailCheckOutcome {
    const { projectId, evaluatorType, guardrail } = input;
    if (exactCheckTimedOut({ evaluatorType, result })) return NO_ANSWER;
    if (codeGotNoTurn(result)) {
      logger.warn(
        { projectId, guardrailId: guardrail.id, evaluatorType },
        "guardrail check found too many code runs in progress",
      );
      return NO_ANSWER;
    }
    void this.recordCost({ input, result });
    return { status: "evaluated", result };
  }

  private async recordCost({
    input,
    result,
  }: {
    input: GuardrailCheckInput;
    result: SingleEvaluationResult;
  }): Promise<void> {
    const billed = billedCostOf(result);
    if (billed.kind === "unbilled") return;
    const { cost } = billed;

    try {
      await this.ledger.recordCost({
        id: generate(COST_KSUID_PREFIX).toString(),
        projectId: input.projectId,
        costType: "GUARDRAIL",
        costName: input.guardrail.name,
        referenceType: "CHECK",
        referenceId: input.guardrail.monitorId,
        amount: cost.amount,
        currency: cost.currency,
        extraInfo: {
          guardrail_id: input.guardrail.id,
          decision: guardrailDecisionOf(result),
        },
      });
    } catch (error) {
      logger.warn(
        { guardrailId: input.guardrail.id, projectId: input.projectId, error },
        "guardrail cost not recorded",
      );
    }
  }
}

/** A custom or code evaluator reads the guardrail's fields as its own inputs, as the door does. */
function guardrailDataOf(input: GuardrailCheckInput): RunEvaluatorInput["data"] {
  return passesEvaluatorDataThrough(input.evaluatorType)
    ? {
        type: "custom",
        data: {
          ...input.data,
          ...guardrailMappedVariablesOf({ data: input.data, mappings: input.mappings }),
        },
      }
    : { type: "default", data: input.data };
}

/**
 * What the check said, as the cost row records it. An error is neither: whether the gateway let
 * the request through depends on its fail-open or fail-closed setting, which is not visible here.
 */
function guardrailDecisionOf(result: SingleEvaluationResult): "block" | "allow" | "error" {
  if (result.status === "error") return "error";
  return result.status === "processed" && result.passed === false ? "block" : "allow";
}

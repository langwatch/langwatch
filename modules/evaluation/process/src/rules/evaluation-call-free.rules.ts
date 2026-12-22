import type {
  EvaluationExecutionResult,
  ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { EvaluatorEngine, SingleEvaluationResult } from "@langwatch/evaluator-contract";

import {
  DETERMINISTIC_COST,
  deterministicResultOf,
  isQueryEngine,
} from "./evaluation-deterministic.rules.ts";
import { executionResultOf } from "./evaluation-execution-result.rules.ts";
import { judgeVariablesCheckOf } from "./evaluation-missing-variables.rules.ts";
import { isTopicClusteringEngine, topicResultOf } from "./evaluation-topic-clustering.rules.ts";

/**
 * Results that need no evaluator call and no daily cap hold. A query engine reads a column the
 * micro-batch already selected (ADR-247). A topic clustering item reads the topic its window found;
 * the window held the cap (ADR-262). A judge missing a variable is an error, unasked. Pure.
 */
export type CallFreeResult<T> = { kind: "answered"; result: T } | { kind: "call" };

/** A draft test row: a query reads the row; one row alone has no topics to show. */
export function callFreeDraftResultOf({
  engine,
  variables,
}: {
  engine: EvaluatorEngine | null | undefined;
  variables: Readonly<Record<string, unknown>>;
}): CallFreeResult<SingleEvaluationResult> {
  if (isQueryEngine(engine)) {
    return { kind: "answered", result: deterministicResultOf({ engine, variables }) };
  }
  if (isTopicClusteringEngine(engine)) {
    return { kind: "answered", result: topicResultOf({ topic: undefined, isConversation: false }) };
  }
  return { kind: "call" };
}

/** A queued evaluation: a query's column at no cost, or the item's topic with its window share. */
export function callFreeExecutionResultOf({
  data,
  engine,
  variables,
  settings,
  selectedVariables,
}: {
  data: Pick<ExecuteEvaluationCommandData, "batch" | "threadId">;
  engine: EvaluatorEngine | null | undefined;
  variables: Readonly<Record<string, unknown>> | null | undefined;
  settings: Record<string, unknown> | null | undefined;
  /** The names the run's query gives it; absent when its own mappings build the data. */
  selectedVariables?: readonly string[] | undefined;
}): CallFreeResult<EvaluationExecutionResult> {
  const inputs = { ...variables };
  if (isQueryEngine(engine)) {
    const answer = deterministicResultOf({ engine, variables });
    const result = executionResultOf({ result: answer, evaluationThreadId: undefined, inputs });
    return { kind: "answered", result: { ...result, cost: DETERMINISTIC_COST } };
  }
  if (isTopicClusteringEngine(engine)) {
    const topic = data.batch?.topic;
    const answer = topicResultOf({ topic, isConversation: Boolean(data.threadId) });
    const result = executionResultOf({ result: answer, evaluationThreadId: undefined, inputs });
    return { kind: "answered", result };
  }
  const check = judgeVariablesCheckOf({ engine, settings, selectedVariables });
  if (check.kind === "missing") {
    const result = executionResultOf({
      result: check.error,
      evaluationThreadId: undefined,
      inputs,
    });
    return { kind: "answered", result };
  }
  return { kind: "call" };
}

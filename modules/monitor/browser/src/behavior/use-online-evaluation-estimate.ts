/**
 * The cost strip's figures for the statement being edited: counted by
 * evaluations.estimateOnlineEvaluationCost once the statement parses and typing pauses (ADR-243).
 */
import {
  ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS,
  type OnlineEvaluationEstimate,
} from "@langwatch/evaluation-contract";

import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** The engine the strip prices until How to judge picks one: the hosted decision model. */
const ESTIMATED_ENGINE = { kind: "decision" } as const;

export type CostEstimate =
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "counting" }>
  | Readonly<{ status: "estimated"; estimate: Extract<OnlineEvaluationEstimate, { valid: true }> }>
  | Readonly<{ status: "refused"; message: string }>
  | Readonly<{ status: "failed" }>;

export function useOnlineEvaluationEstimate({
  projectId,
  statement,
  parses,
}: {
  projectId: string;
  statement: string;
  /** Whether describe accepted this statement; a refused one is never counted. */
  parses: boolean;
}): CostEstimate {
  const debounced = useDebouncedValue({
    value: statement,
    delayMs: ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS,
  });
  const isSettled = parses && debounced === statement && statement.trim().length > 0;

  const estimate = monitorApi.evaluations.estimateOnlineEvaluationCost.useQuery(
    { projectId, level: "trace", query: debounced.trim(), engine: ESTIMATED_ENGINE },
    { enabled: isSettled },
  );

  if (!parses) return { status: "waiting" };
  if (!isSettled || estimate.isFetching) return { status: "counting" };
  if (estimate.isError) return { status: "failed" };
  const data = estimate.data;
  if (!data) return { status: "counting" };
  if (!data.valid) return { status: "refused", message: data.issues[0]?.message ?? "" };
  return { status: "estimated", estimate: data };
}

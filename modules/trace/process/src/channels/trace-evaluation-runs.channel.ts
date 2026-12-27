import type { EvaluationApi } from "@langwatch/evaluation-contract";

/**
 * What trace asks evaluation: a run's identity and pages of finished runs, for its outcomes, and
 * to store the evaluations an old trace comes with. Bound to evaluation's API, not a peer, since
 * evaluation depends on trace (§5).
 */
export type TraceEvaluationRuns = Pick<
  EvaluationApi,
  "findRunByEvaluationId" | "listEvaluationOutcomes" | "importEvaluations"
>;

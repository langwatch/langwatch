/**
 * Running an online evaluation after another evaluation's result: the run's id, what it carries of
 * the upstream result, and the variables the judge reads it from. Pure. ADR-249.
 */
import { createHash } from "node:crypto";

import type {
  EvaluationReportedEventData,
  ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { MONITOR_UPSTREAM_VARIABLES } from "@langwatch/monitor-contract";

export type EvaluationDependency = NonNullable<ExecuteEvaluationCommandData["dependency"]>;

/** Why a dependent run judged nothing, as the dropped run records it. */
export const DEPENDENT_SKIP = {
  awaitsUpstream:
    "The online evaluation runs when the result it reads lands, not when the trace settles",
} as const;

/**
 * One id per upstream result and dependent evaluation, so a redelivered result queues and judges
 * the same run, and the receipt judges it once.
 */
export function dependentEvaluationIdOf({
  upstreamEvaluationId,
  monitorId,
}: {
  upstreamEvaluationId: string;
  monitorId: string;
}): string {
  const digest = createHash("sha256").update(`${upstreamEvaluationId}\0${monitorId}`).digest("hex");
  return `eval_dep_${digest.slice(0, 32)}`;
}

/** The upstream result a dependent run carries, from the reported event. */
export function dependencyOf(
  data: Pick<
    EvaluationReportedEventData,
    "evaluatorId" | "evaluationId" | "status" | "label" | "passed" | "score" | "details"
  >,
): EvaluationDependency {
  return {
    evaluatorId: data.evaluatorId,
    evaluationId: data.evaluationId,
    status: data.status,
    label: data.label ?? null,
    passed: data.passed ?? null,
    score: data.score ?? null,
    details: data.details ?? null,
  };
}

/**
 * The result as text: "error" or "skipped" for a run that judged nothing, else its label, else
 * passed or failed, else its score; empty when none.
 */
function resultText(dependency: EvaluationDependency): string {
  if (dependency.status && dependency.status !== "processed") return dependency.status;
  if (dependency.label) return dependency.label;
  if (typeof dependency.passed === "boolean") return dependency.passed ? "passed" : "failed";
  return typeof dependency.score === "number" ? String(dependency.score) : "";
}

/** The upstream result as the judge reads it: `upstream_result` and `upstream_details`. */
export function upstreamVariablesOf(dependency: EvaluationDependency): Record<string, string> {
  const [result, details] = MONITOR_UPSTREAM_VARIABLES;
  return { [result]: resultText(dependency), [details]: dependency.details ?? "" };
}

/** The query's variables with the upstream result added; a selected variable keeps its name. */
export function withUpstreamVariables({
  variables,
  dependency,
}: {
  variables: Readonly<Record<string, unknown>>;
  dependency: EvaluationDependency | undefined;
}): Readonly<Record<string, unknown>> {
  if (!dependency) return variables;
  return { ...upstreamVariablesOf(dependency), ...variables };
}

/**
 * What the judge reads beyond the trace: the statement's variables, which already carry the
 * upstream result; else, when nothing was selected, the upstream result beside the mappings.
 */
export function judgedInputsOf({
  variables,
  dependency,
}: {
  variables: Readonly<Record<string, unknown>> | undefined;
  dependency: EvaluationDependency | undefined;
}): { variables?: Record<string, unknown>; upstream?: Record<string, unknown> } {
  if (variables) return { variables: { ...variables } };
  return dependency ? { upstream: upstreamVariablesOf(dependency) } : {};
}

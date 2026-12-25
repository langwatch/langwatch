/**
 * What one judge call of a stored evaluation costs, for a backfill's preview: its recent results'
 * average, else the engine the draft estimate prices. Pure. ADR-277.
 */
import {
  DECISION_ASKS_MAX,
  type OnlineEvaluationEstimateInput,
} from "@langwatch/evaluation-contract";
import { type EvaluatorEngine, PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";

import type { OnlineEvaluationResultBucket } from "../repositories/online-evaluation-results.repository.ts";
import type { ResolvedEvaluatorVersion } from "./evaluation-resolved-version.rules.ts";

const VERDICT_KINDS = { pass_fail: "boolean", score: "score", category: "category" } as const;

type QuestionKinds = NonNullable<OnlineEvaluationEstimateInput["engine"]["questionKinds"]>;

/** The kind of each question a decision judge asks: its verdict, its questions, its reason. */
function questionKindsOf(engine: Extract<EvaluatorEngine, { kind: "decision" }>): QuestionKinds {
  const extra = (engine.questions ?? []).map((question) => question.kind);
  const reason: QuestionKinds = engine.reasons ? ["category"] : [];
  return [VERDICT_KINDS[engine.resultType], ...extra, ...reason].slice(0, DECISION_ASKS_MAX);
}

/** Whether a judge call can cost anything: a column of the query or inline code never does. */
export function paysJudge(engine: EvaluatorEngine | null): boolean {
  if (!engine) return true;
  return engine.kind !== "query" && !(engine.kind === "code" && engine.source === "inline");
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** The stored evaluation as the draft estimate asks for it (ADR-243). */
export function estimateInputOf({
  monitor,
  query,
  byConversation,
  resolved,
  engine,
  settings,
}: {
  monitor: Pick<MonitorWithEvaluator, "projectId">;
  query: string;
  byConversation: boolean;
  resolved: ResolvedEvaluatorVersion;
  engine: EvaluatorEngine | null;
  settings: Record<string, unknown> | null | undefined;
}): OnlineEvaluationEstimateInput {
  const { model, prompt } = settings ?? {};
  const said = { ...(isText(model) ? { model } : {}), ...(isText(prompt) ? { prompt } : {}) };
  const priced = (): OnlineEvaluationEstimateInput["engine"] => {
    if (resolved.evaluatorType === PII_DETECTION_EVALUATOR) return { kind: "pii" };
    if (engine?.kind === "llm_judge") return { kind: "llm_judge", ...said };
    if (engine?.kind !== "decision") return { kind: engine?.kind ?? "specialised" };
    const questionKinds = questionKindsOf(engine);
    return { kind: "decision", ...said, questions: questionKinds.length, questionKinds };
  };
  return {
    projectId: monitor.projectId,
    level: byConversation ? "conversation" : "trace",
    query,
    engine: priced(),
  };
}

/** What a run of this version cost on average; empty when none recorded a cost. */
export function findAverageCost({
  buckets,
  version,
}: {
  buckets: readonly OnlineEvaluationResultBucket[];
  version: number | null;
}): number[] {
  const same = buckets.filter((bucket) => bucket.version === version);
  const priced = same.reduce((sum, bucket) => sum + bucket.costCount, 0);
  if (priced === 0) return [];
  return [same.reduce((sum, bucket) => sum + bucket.costUsd, 0) / priced];
}

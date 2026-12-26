import {
  ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS,
  type OnlineEvaluationEstimate,
} from "@langwatch/evaluation-contract";
/**
 * The cost strip's figures for the statement being edited: counted by
 * evaluations.estimateOnlineEvaluationCost once the statement parses and typing pauses (ADR-243).
 */
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";

import type { CheckedCondition } from "../model/online-evaluation-preconditions.ts";
import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** What the strip prices until How to judge picks: the hosted decision model, a yes or no check. */
const UNPICKED_ENGINE = { kind: "decision" } as const;

/** The engine a draft is priced as: its kind, and for a judge its model, prompt and questions. */
export type EstimatedEngine = Readonly<{
  kind: "llm_judge" | "decision" | "code" | "query" | "pii" | "specialised";
  model?: string;
  prompt?: string;
  questions?: number;
  /** The kind of each question a decision model asks, verdict first. */
  questionKinds?: ("boolean" | "score" | "category")[];
}>;

export type CostEstimate =
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "counting" }>
  | Readonly<{
      status: "estimated";
      estimate: Extract<OnlineEvaluationEstimate, { valid: true }>;
      /** The engine it was priced as; absent, the hosted decision model before one is picked. */
      engine: EstimatedEngine["kind"] | undefined;
      /** Whether the draft names a model; absent, the price is for the default decision model. */
      isModelPicked: boolean;
      /**
       * Why no cost is shown though the counts are: the project has no decision model to run the
       * draft on, none is chosen yet, or the LLM judge's model is one the project cannot call.
       */
      withheld?: "no_decision_model" | "no_model_picked" | "model_not_callable";
    }>
  | Readonly<{ status: "refused"; message: string }>
  | Readonly<{ status: "failed" }>;

export function useOnlineEvaluationEstimate({
  projectId,
  statement,
  level = "trace",
  parses,
  engine,
  sample,
  preconditions,
}: {
  projectId: string;
  statement: string;
  /** The level the statement is written for; a conversation counts conversations. */
  level?: MonitorQueryLevel;
  /** Whether describe accepted this statement; a refused one is never counted. */
  parses: boolean;
  /** The engine How to judge picked; absent, priced as the hosted decision model. */
  engine?: EstimatedEngine | undefined;
  /** The share of matches judged, 0 to 1. */
  sample?: number | undefined;
  /** The conditions under Only when a match must also meet to be judged. */
  preconditions?: readonly CheckedCondition[] | undefined;
}): CostEstimate {
  const draft = JSON.stringify({
    statement,
    level,
    engine: engine ?? null,
    sample: sample ?? 1,
    preconditions,
  });
  const debounced = useDebouncedValue({
    value: draft,
    delayMs: ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS,
  });
  const settled = JSON.parse(debounced) as {
    statement: string;
    level: MonitorQueryLevel;
    engine: EstimatedEngine | null;
    sample: number;
    preconditions?: CheckedCondition[];
  };
  const isSettled = parses && debounced === draft && statement.trim().length > 0;

  const estimate = monitorApi.evaluations.estimateOnlineEvaluationCost.useQuery(
    {
      projectId,
      level: settled.level,
      query: settled.statement.trim(),
      engine: settled.engine ?? UNPICKED_ENGINE,
      ...(settled.sample < 1 ? { sample: settled.sample } : {}),
      ...(settled.preconditions ? { preconditions: settled.preconditions } : {}),
    },
    { enabled: isSettled },
  );

  if (!parses) return { status: "waiting" };
  if (!isSettled || estimate.isFetching) return { status: "counting" };
  if (estimate.isError) return { status: "failed" };
  const data = estimate.data;
  if (!data) return { status: "counting" };
  if (!data.valid) return { status: "refused", message: data.issues[0]?.message ?? "" };
  return {
    status: "estimated",
    estimate: data,
    engine: settled.engine?.kind,
    isModelPicked: settled.engine?.model !== undefined,
  };
}

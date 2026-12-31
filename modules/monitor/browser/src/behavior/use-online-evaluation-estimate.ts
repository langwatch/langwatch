import {
  ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS,
  type OnlineEvaluationEstimate,
} from "@langwatch/evaluation-contract";
/**
 * The cost strip's figures for the statement being edited: counted by
 * evaluations.estimateOnlineEvaluationCost once the statement parses and typing pauses (ADR-243).
 */
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";
import type { EstimatedEngine } from "@langwatch/monitor-contract/draft";
import { useState } from "react";

import type { CheckedCondition } from "../model/online-evaluation-preconditions.ts";
import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** What the strip prices until How to judge picks: the hosted decision model, a yes or no check. */
const UNPICKED_ENGINE = { kind: "decision" } as const;

type Counted = Extract<OnlineEvaluationEstimate, { valid: true }>;

/** What a change of judge or sample leaves as it was counted. */
export type KeptCounts = Readonly<{
  matched: Counted["matched"];
  /** The calls, while the sample is the one they were counted on. */
  calls?: Counted["calls"] | undefined;
}>;

export type CostEstimate =
  | Readonly<{ status: "waiting" }>
  | Readonly<{
      status: "counting";
      /** The counts of the same matches, while only what a call costs is worked out again. */
      kept?: KeptCounts | undefined;
    }>
  | Readonly<{
      status: "estimated";
      estimate: Counted;
      /** The engine it was priced as; absent, the hosted decision model before one is picked. */
      engine: EstimatedEngine["kind"] | undefined;
      /**
       * Why no cost is shown though the counts are: the project has no decision model to run the
       * draft on, none is chosen yet, or the LLM judge's model is one the project cannot call.
       */
      withheld?: "no_decision_model" | "no_model_picked" | "model_not_callable";
    }>
  | Readonly<{ status: "refused"; message: string }>
  | Readonly<{ status: "failed" }>;

/** What decides which items match, whatever judges them and however many are judged. */
function matchKeyOf(draft: {
  statement: string;
  level: MonitorQueryLevel;
  preconditions?: readonly CheckedCondition[] | undefined;
}): string {
  return JSON.stringify([draft.statement.trim(), draft.level, draft.preconditions]);
}

type LastCounted = Readonly<{ draft: string; matchKey: string; sample: number; counted: Counted }>;

/** The last counts, while the draft still matches the same items. */
function keptOf({
  last,
  matchKey,
  sample,
}: {
  last: LastCounted | undefined;
  matchKey: string;
  sample: number;
}): KeptCounts | undefined {
  if (last?.matchKey !== matchKey) return undefined;
  const { matched, calls } = last.counted;
  return last.sample === sample ? { matched, calls } : { matched };
}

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
    // A draft at its saved limits is longer than a URL may be, so it goes in a POST's body.
    { enabled: isSettled, trpc: { context: { longInput: true } } },
  );

  const [last, setLast] = useState<LastCounted>();
  const data = estimate.data;
  const isCounted = isSettled && !estimate.isFetching && !estimate.isError;
  if (isCounted && data?.valid && last?.draft !== debounced) {
    const { sample: counted } = settled;
    setLast({ draft: debounced, matchKey: matchKeyOf(settled), sample: counted, counted: data });
  }

  if (!parses) return { status: "waiting" };
  const kept = keptOf({
    last,
    matchKey: matchKeyOf({ statement, level, preconditions }),
    sample: sample ?? 1,
  });
  if (!isSettled || estimate.isFetching) return { status: "counting", kept };
  if (estimate.isError) return { status: "failed" };
  if (!data) return { status: "counting", kept };
  if (!data.valid) return { status: "refused", message: data.issues[0]?.message ?? "" };
  return {
    status: "estimated",
    estimate: data,
    engine: settled.engine?.kind,
  };
}

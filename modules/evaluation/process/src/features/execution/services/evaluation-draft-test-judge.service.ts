/** One trace of an online evaluation test, judged by the draft (ADR-244). */
import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
import { isLlmJudgeEvaluator, type SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { nowEpochMs } from "@langwatch/time";

import { callFreeDraftResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { draftDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import type { DraftTestTraceInput } from "../../../rules/evaluation-draft-test.rules.ts";
import { checkCallsNoModel } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

/** One answer, with how long its judge took; no time where no judge was asked. */
export type TimedResult = Readonly<{ result: SingleEvaluationResult; durationMs?: number }>;

/** A check that calls no model answers at once, so its time says nothing. */
export function timedResultOf({
  result,
  evaluatorType,
  startedAt,
}: {
  result: SingleEvaluationResult;
  evaluatorType: string;
  startedAt: number;
}): TimedResult {
  if (checkCallsNoModel(evaluatorType)) return { result };
  return { result, durationMs: nowEpochMs() - startedAt };
}

/**
 * One call; a failure is that trace's error, never the whole test's. A call still running at the
 * deadline answers as out of time; it is told to stop, and its cost is written if it finishes.
 */
export async function judgeDraftTrace({
  deps,
  projectId,
  draft,
  userId,
  signal,
  input,
}: {
  deps: Readonly<{
    runner: Pick<EvaluationVerdictRunService, "runDraft">;
    costs: Pick<EvaluationCostService, "recordEntry">;
  }>;
  projectId: string;
  draft: OnlineEvaluationTestInput["draft"];
  userId: string;
  signal: AbortSignal;
  input: DraftTestTraceInput;
}): Promise<TimedResult> {
  const { traceId, variables, mapped } = input;
  if (mapped?.kind === "settled") return { result: mapped.result };
  const callFree = callFreeDraftResultOf({ engine: draft.engine, variables });
  if (callFree.kind === "answered") return { result: callFree.result };
  const startedAt = nowEpochMs();
  const { evaluatorType } = draft;
  const { droppedCategories, systemInstructions, traceMedia = input.traceMedia } = mapped ?? {};
  const run = Promise.resolve()
    .then(() =>
      deps.runner.runDraft({
        projectId,
        evaluatorType,
        data: mapped?.data ?? draftDataOfVariables({ evaluatorType, variables }),
        droppedCategories,
        systemInstructions,
        traceMedia,
        settings: draft.settings,
        engine: draft.engine,
        ...(draft.workflowId === undefined ? {} : { workflowId: draft.workflowId }),
        ...(draft.evaluatorVersion === undefined
          ? {}
          : { evaluatorVersion: draft.evaluatorVersion }),
        ...(draft.evaluatorId !== undefined && isLlmJudgeEvaluator(evaluatorType)
          ? { evaluatorId: draft.evaluatorId }
          : {}),
        ...(draft.code === undefined ? {} : { unsavedCode: draft.code }),
        signal,
      }),
    )
    .then((result) => {
      void recordDraftTestCost({ costs: deps.costs, projectId, draft, userId, traceId, result });
      return result;
    })
    .catch((error: unknown) => failedRun({ projectId, traceId, error }));
  const result = await Promise.race([run, outOfTimeWhen(signal)]);
  return timedResultOf({ result, evaluatorType, startedAt });
}

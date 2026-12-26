/** One trace of an online evaluation test, judged by the draft (ADR-244). */
import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

import { callFreeDraftResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { evaluatorDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import type { DraftTestTraceInput } from "../../../rules/evaluation-draft-test.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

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
  costIdOf,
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
  /** A background run names each row's cost row; a test's gets a new id. */
  costIdOf?: (traceId: string) => string;
}): Promise<SingleEvaluationResult> {
  const { traceId, variables, mapped } = input;
  if (mapped?.kind === "settled") return mapped.result;
  const callFree = callFreeDraftResultOf({ engine: draft.engine, variables });
  if (callFree.kind === "answered") return callFree.result;
  const { evaluatorType } = draft;
  const { droppedCategories, systemInstructions, traceMedia = input.traceMedia } = mapped ?? {};
  const run = Promise.resolve()
    .then(() =>
      deps.runner.runDraft({
        projectId,
        evaluatorType,
        data: mapped?.data ?? evaluatorDataOfVariables({ evaluatorType, variables }),
        droppedCategories,
        systemInstructions,
        traceMedia,
        settings: draft.settings,
        engine: draft.engine,
        ...(draft.workflowId === undefined ? {} : { workflowId: draft.workflowId }),
        ...(draft.evaluatorVersion === undefined
          ? {}
          : { evaluatorVersion: draft.evaluatorVersion }),
        ...(draft.code === undefined ? {} : { unsavedCode: draft.code }),
        signal,
      }),
    )
    .then((result) => {
      void recordDraftTestCost({
        costs: deps.costs,
        projectId,
        draft,
        userId,
        traceId,
        ...(costIdOf === undefined ? {} : { costId: costIdOf(traceId) }),
        result,
      });
      return result;
    })
    .catch((error: unknown) => failedRun({ projectId, traceId, error }));
  return Promise.race([run, outOfTimeWhen(signal)]);
}

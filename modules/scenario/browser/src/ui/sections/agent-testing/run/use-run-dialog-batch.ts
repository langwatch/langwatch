/**
 * @see specs/features/agent-testing/run-dialog.feature
 * @see specs/features/agent-testing/live-single-scenario-run.feature
 * @see specs/suites/run-plan-identity-by-name.feature
 */

import { scenarioClient } from "@langwatch/scenario-client";
import { getSuiteSetId } from "@langwatch/suite-contract";
import { useCallback } from "react";
import { flushSync } from "react-dom";

import { useAgentTestingStore } from "../../../../behavior/agent-testing/use-agent-testing-store.ts";
import { api } from "../../../../behavior/scenario-api.ts";
import { type RunAttempt, useRunAttempt } from "../../../../behavior/suites/use-run-attempt.ts";
import { useModelProvidersSettings } from "../../../../behavior/use-model-providers-settings.ts";
import type { TargetValue } from "../../../../model/scenario-target.ts";
import { writeScenarioTarget } from "../../use-scenario-target.ts";
import { type RunScope, toSuiteScope } from "./run-configuration.ts";
import type { RunStartedInfo } from "./run-dialog-types.ts";
import type { RunDialogSubmitInput, SuiteTargets } from "./use-run-dialog-submit.ts";

export type BatchRunInput = RunDialogSubmitInput & {
  projectId: string;
  suiteTargets: SuiteTargets;
  noteInput: string | undefined;
  surfaceError: (error: unknown) => void;
};

/**
 * The one scenario a run covers, when a hand-picked scope names exactly one.
 */
function soleScenarioOf(scope: RunScope): string | null {
  if (scope.mode !== "scenarios" || scope.scenarioIds.length !== 1) return null;
  return scope.scenarioIds[0] ?? null;
}

/**
 * Remembers the agent the run went against.
 */
function rememberTarget({
  projectId,
  target,
  soleScenarioId,
  setLastRunTarget,
}: {
  projectId: string;
  target: TargetValue;
  soleScenarioId: string | null;
  setLastRunTarget: (target: TargetValue) => void;
}): void {
  if (!target) return;
  setLastRunTarget(target);
  if (soleScenarioId) {
    writeScenarioTarget({ projectId, scenarioId: soleScenarioId, target });
  }
}

/**
 * What the caller learns once a plan run is queued: the run set is the
 * plan's own, so the drawer and runs rail read it back under that plan.
 * A one-scenario run also names it and the agent, opening before it has an id.
 */
function runStartedInfoOf({
  batchRunId,
  suiteId,
  planSlug,
  soleScenarioId,
  target,
}: {
  batchRunId: string;
  suiteId: string;
  planSlug: string;
  soleScenarioId: string | null;
  target: TargetValue;
}): RunStartedInfo {
  return {
    batchRunId,
    scenarioSetId: getSuiteSetId(suiteId),
    planSlug,
    ...(soleScenarioId
      ? {
          scenarioId: soleScenarioId,
          ...(target ? { targetId: target.id } : {}),
        }
      : {}),
  };
}

/**
 * Queues a run under the name the dialog holds.
 */
function useQueuePlanRun(input: BatchRunInput) {
  const utils = api.useUtils();
  const scenarioUtils = scenarioClient.useUtils();
  const runPlan = api.suites.runPlan.useMutation({
    onSuccess: () => {
      void utils.suites.getAll.invalidate();
      void utils.suites.getSummaries.invalidate();
      void scenarioUtils.scenarios.getSuiteRunData.invalidate();
    },
  });
  const { projectId, target, noteInput, runParameters, suiteTargets } = input;
  const { runName, scope, scopedScenarioIds, evaluators } = input;
  const { repeatCount, runOneAtATime, simulatorModel, judgeModel, traceWait } = input;
  const setLastRunTarget = useAgentTestingStore((state) => state.setLastRunTarget);

  const queuePlanRun = useCallback(
    async (attempt: RunAttempt): Promise<RunStartedInfo> => {
      const soleScenarioId = soleScenarioOf(scope);
      rememberTarget({ projectId, target, soleScenarioId, setLastRunTarget });
      const result = await runPlan.mutateAsync({
        projectId,
        name: runName.trim(),
        config: {
          scope: toSuiteScope(scope),
          // Only a hand-picked scope names its scenarios; every other one
          // resolves against the project at run time.
          ...(scope.mode === "scenarios" ? { scenarioIds: scopedScenarioIds } : {}),
          targets: suiteTargets ?? [],
          repeatCount,
          runOneAtATime,
          simulatorModel,
          judgeModel,
          traceQuietPeriodMs: traceWait.traceQuietPeriodMs,
          traceWaitTimeoutMs: traceWait.traceWaitTimeoutMs,
          evaluators,
        },
        idempotencyKey: attempt.idempotencyKey,
        batchRunId: attempt.batchRunId,
        note: noteInput,
        parameters: runParameters,
      });
      return runStartedInfoOf({
        batchRunId: result.batchRunId ?? attempt.batchRunId,
        suiteId: result.suiteId,
        planSlug: result.planSlug,
        soleScenarioId,
        target,
      });
    },
    [
      projectId,
      target,
      runName,
      scope,
      scopedScenarioIds,
      suiteTargets,
      repeatCount,
      runOneAtATime,
      simulatorModel,
      judgeModel,
      traceWait,
      evaluators,
      noteInput,
      runParameters,
      setLastRunTarget,
      runPlan,
    ],
  );

  return { queuePlanRun, isPlanPending: runPlan.isPending };
}

/** Starts the run the dialog holds, and holds the attempt behind it. */
export function useBatchRun(input: BatchRunInput) {
  const { subject, projectId, onClose, onRunStarted, surfaceError } = input;
  const { setInlineError, setMissingProvider } = input;
  const { takeRunAttempt, clearRunAttempt } = useRunAttempt();
  const { queuePlanRun, isPlanPending } = useQueuePlanRun(input);
  const { hasEnabledProviders } = useModelProvidersSettings({
    projectId: projectId || undefined,
  });
  // One identity per attempt, not per click. The dialog stays open when the
  // call fails, and a request that timed out may already be accepted, so a
  // retry has to carry the same key or the server queues a second batch.
  // Editing the note, the parameters or the targets starts a new attempt.
  const attemptKey = JSON.stringify([
    subject,
    input.runName,
    input.scope,
    input.suiteTargets,
    input.repeatCount,
    input.runOneAtATime,
    input.simulatorModel,
    input.judgeModel,
    input.traceWait,
    input.noteInput,
    input.runParameters,
    input.evaluators,
  ]);

  const run = useCallback(async () => {
    if (!subject || !projectId) return;
    setInlineError(null);
    setMissingProvider(false);
    // Refused before an attempt is taken, so the person can set a provider up
    // and press Run again on the same identity.
    if (!hasEnabledProviders) {
      setMissingProvider(true);
      return;
    }
    const attempt = takeRunAttempt(attemptKey);
    try {
      const started = await queuePlanRun(attempt);
      clearRunAttempt();
      // The dialog goes first, and it is gone before the drawer opens. A
      // dialog that tears down over a drawer that has just opened is read as
      // an interaction outside that drawer, and the drawer closes itself on
      // the run it was opened for. flushSync is what makes "first" mean the
      // commit and not the queue.
      flushSync(() => onClose());
      onRunStarted(started);
    } catch (error) {
      surfaceError(error);
    }
  }, [
    subject,
    projectId,
    attemptKey,
    hasEnabledProviders,
    takeRunAttempt,
    clearRunAttempt,
    queuePlanRun,
    onClose,
    onRunStarted,
    setInlineError,
    setMissingProvider,
    surfaceError,
  ]);

  return { run, isBusy: isPlanPending };
}

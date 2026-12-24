import {
  describeError,
  isHandledByGlobalHandler,
  showErrorToast,
} from "@langwatch/browser-host/errors";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import type { EvaluatorAttachment } from "@langwatch/scenario-contract";
import type { SuiteTarget } from "@langwatch/suite-contract";
import { useCallback } from "react";

import { useAgents } from "../../../../behavior/agents/use-agents.ts";
import { useAllPromptsForProject } from "../../../../behavior/prompts/use-all-prompts-for-project.ts";
import type { toLineRunParameters } from "../../../../model/agent-testing/run/parameter-line.ts";
import type { JudgeTraceWaitMs } from "../../../../model/judge-trace-wait.ts";
import type { TargetValue } from "../../../../model/scenario-target.ts";
import type { ParameterFieldError } from "../run-parameters/parameter-suggestions.ts";
import type { RunScope } from "./run-configuration.ts";
import type { RunDialogSubject, RunStartedInfo, RunTarget } from "./run-dialog-types.ts";
import { useBatchRun } from "./use-run-dialog-batch.ts";

/** The overrides a queued run carries, when the dialog collected any. */
type RunParameters = ReturnType<typeof toLineRunParameters>;

/**
 * The targets a suite run is written against: what was chosen, the overrides it was
 * chosen with, and the bindings the suite already held for it.
 */
function toSuiteTargets({
  runTargets,
  runParameters,
  secretParameterNames,
  persistedTarget,
}: {
  /** The agent, or the targets of a comparison. */
  runTargets: readonly RunTarget[];
  runParameters: RunParameters;
  /** The keys of the secret rows; their values are never written down. */
  secretParameterNames: string[] | undefined;
  persistedTarget?: SuiteTarget | null;
}): SuiteTarget[] | undefined {
  if (runTargets.length === 0) return undefined;

  return runTargets.map((target) => {
    const keepsMappings =
      target.type === "prompt" &&
      persistedTarget?.type === "prompt" &&
      persistedTarget.referenceId === target.id;

    const ownParameters = target.runParameters ?? runParameters;
    return {
      type: target.type,
      referenceId: target.id,
      ...(keepsMappings && persistedTarget.scenarioMappings
        ? { scenarioMappings: persistedTarget.scenarioMappings }
        : {}),
      ...(ownParameters ? { runParameters: ownParameters } : {}),
      ...(secretParameterNames ? { runSecretParameterNames: secretParameterNames } : {}),
    };
  });
}

export type SuiteTargets = ReturnType<typeof toSuiteTargets>;

/** The note as the server takes it: trimmed, and absent when empty. */
function toNoteInput(note: string): string | undefined {
  const trimmed = note.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export type RunDialogSubmitInput = {
  subject: RunDialogSubject | null;
  target: TargetValue;
  /**
   * The name the run goes out under.
   */
  runName: string;
  /** The agent, or the targets of a comparison, each with its own overrides. */
  runTargets: readonly RunTarget[];
  /** What the run covers, which only the New run plan entry point chooses. */
  scope: RunScope;
  /** The scenarios that scope holds right now. */
  scopedScenarioIds: string[];
  repeatCount: number;
  /** The most runs in flight at once, null for no limit; saved on the plan. */
  maxParallel: number | null;
  simulatorModel: string | null;
  judgeModel: string | null;
  /** The judge's trace wait in milliseconds; null leaves it to the scenario or project. */
  traceWait: JudgeTraceWaitMs;
  note: string;
  runParameters: RunParameters;
  /** The overrides the suite may remember: everything but the secrets. */
  storableRunParameters: RunParameters;
  /** The keys of the secret rows, which is all the suite may remember of them. */
  storableSecretNames: string[] | undefined;
  /** The plan's own evaluators, beside the ones the suites in scope attach. */
  evaluators: EvaluatorAttachment[];
  onRunStarted: (info: RunStartedInfo) => void;
  onClose: () => void;
  setInlineError: (error: unknown) => void;
  /** A refusal that names one parameter reads under the field that holds it. */
  setParameterError: (error: ParameterFieldError | null) => void;
  setMissingProvider: (missing: boolean) => void;
};

/** Whether the project has anything at all to run a scenario against. */
function useHasAnyTarget(subject: RunDialogSubject | null) {
  const { project } = useOrganizationTeamProject();
  const { data: agents } = useAgents({
    projectId: project?.id,
    enabled: !!subject,
  });
  const { data: prompts } = useAllPromptsForProject();
  const hasAgent = (agents ?? []).length > 0;
  const hasPublishedPrompt = (prompts ?? []).some((prompt) => prompt.version > 0);
  return hasAgent || hasPublishedPrompt;
}

/** The one parameter a refusal names, read off its payload. */
function parameterErrorOf(error: unknown): ParameterFieldError | null {
  const handled = readHandledError(error);
  if (handled?.code !== "scenario_parameter_option_invalid") return null;
  const name = handled.meta.name;
  if (typeof name !== "string" || name === "") return null;
  return {
    name,
    value: handled.meta.value,
    message: describeError({ error }),
  };
}

/**
 * Shows a coded refusal inside the dialog; anything else becomes a toast.
 * A refusal a global handler already showed (the upgrade modal) stays quiet.
 */
function useSurfaceRunError({
  setInlineError,
  setParameterError,
}: {
  setInlineError: (error: unknown) => void;
  setParameterError: (error: ParameterFieldError | null) => void;
}) {
  return useCallback(
    (error: unknown) => {
      if (isHandledByGlobalHandler(error)) return;
      const parameterError = parameterErrorOf(error);
      if (parameterError) {
        setParameterError(parameterError);
        return;
      }
      if (readHandledError(error)) {
        setInlineError(error);
        return;
      }
      showErrorToast({ error, fallbackTitle: "Couldn't start the run" });
    },
    [setInlineError, setParameterError],
  );
}

export function useRunDialogSubmit(input: RunDialogSubmitInput) {
  const { project } = useOrganizationTeamProject();
  const projectId = project?.id ?? "";
  const suiteTargets = toSuiteTargets({
    runTargets: input.runTargets,
    runParameters: input.storableRunParameters,
    secretParameterNames: input.storableSecretNames,
    persistedTarget: input.subject?.kind === "suite" ? input.subject.persistedTarget : null,
  });
  const noteInput = toNoteInput(input.note);
  const hasAnyTarget = useHasAnyTarget(input.subject);
  const surfaceError = useSurfaceRunError({
    setInlineError: input.setInlineError,
    setParameterError: input.setParameterError,
  });

  const batch = useBatchRun({
    ...input,
    projectId,
    suiteTargets,
    noteInput,
    surfaceError,
  });

  return {
    run: batch.run,
    hasAnyTarget,
    isBusy: batch.isBusy,
  };
}

export type RunDialogController = ReturnType<typeof useRunDialogSubmit>;

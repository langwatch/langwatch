/**
 * @see specs/features/agent-testing/run-dialog.feature
 * @see specs/suites/run-notes.feature
 * @see specs/suites/test-suite-run-plan-reuse.feature
 */

import { Dialog } from "@langwatch/design-system/dialog";
import { Box, chakra } from "@langwatch/design-system/primitives";
import { useCallback, useState } from "react";

import { useVoiceAgentsEnabled } from "../../../../behavior/use-voice-agents-enabled.ts";
import { judgeTraceWaitMsOf, judgeTraceWaitProblemOf } from "../../../../model/judge-trace-wait.ts";
import { maxParallelError, maxParallelOf } from "../../../../model/max-parallel.ts";
import { isNoteTooLong } from "../../../elements/agent-testing/run/run-note-field.tsx";
import { OpenListContext } from "../../../elements/agent-testing/shared/open-list-context.ts";
import { RUN_MISSING_MAPPINGS_TOOLTIP } from "../run-evaluators/run-evaluators.ts";
import { RunDialogCallBody } from "./run-dialog-call-body.tsx";
import { RunDialogFields } from "./run-dialog-fields.tsx";
import { RunDialogFooter } from "./run-dialog-footer.tsx";
import type { RunDialogProps, RunDialogSubject } from "./run-dialog-types.ts";
import { type RunDialogForm, subjectKeyOf, useRunDialogForm } from "./use-run-dialog-form.ts";
import { type RunDialogController, useRunDialogSubmit } from "./use-run-dialog-submit.ts";
import { voiceCallTargetOf } from "./voice-call-target.ts";

export type { RunDialogProps, RunDialogSubject, RunStartedInfo } from "./run-dialog-types.ts";

/** What the dialog is called, given what it was opened on. */
function dialogTitle(subject: RunDialogSubject): string {
  if (subject.kind === "plan") return "New run plan";
  if (subject.kind === "all") return "Run · All scenarios";
  return `Run · ${subject.name}`;
}

/**
 * Run waits for a target only when the project has nothing to test, since
 * there is nothing to choose. Every other missing target is a refusal the
 * server names, so the dialog reads the same reason whatever started the run.
 */
function isRunBlocked({
  form,
  controller,
}: {
  form: RunDialogForm;
  controller: RunDialogController;
}): boolean {
  if (controller.isBusy) return true;
  if (isNoteTooLong(form.note) || form.hasMissingSecrets) return true;
  if (form.hasDuplicateCompareRows) return true;
  if (form.runName.trim() === "") return true;
  if (form.caseCount === 0) return true;
  if (form.target) return false;
  return !controller.hasAnyTarget;
}

/**
 * Why the run cannot start, in one sentence. Empty when the run can start, or
 * when the block is one the field-level errors already speak to.
 */
function runBlockedReason({
  subject,
  form,
  controller,
}: {
  subject: RunDialogSubject | null;
  form: RunDialogForm;
  controller: RunDialogController;
}): string | null {
  if (controller.isBusy) return null;
  // The name is what a run plan is, so a run cannot go out without one.
  if (form.runName.trim() === "") return "Give the run a name.";
  if (form.caseCount === 0) {
    if (subject?.kind === "suite") {
      return "This test suite holds no scenario to run.";
    }
    return "The scope holds no scenario to run.";
  }
  if (!form.target && !controller.hasAnyTarget) {
    return "Choose an agent to run against.";
  }
  return null;
}

/**
 * Gives back the set it received when the id is already on the side it asks
 * for, so the state setter sees the same value and the dialog does not
 * re-render on a report that changes nothing.
 */
function withOpenList({
  current,
  id,
  isOpen,
}: {
  current: ReadonlySet<string>;
  id: string;
  isOpen: boolean;
}): ReadonlySet<string> {
  if (current.has(id) === isOpen) return current;
  const next = new Set(current);
  if (isOpen) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * All the dialog's hook state: the two open-list flags, the form, and the
 * submit controller. Kept as one hook so `RunDialog` itself stays a thin
 * wrapper around "compute state, then render".
 */
function useRunDialogState({
  subject,
  onClose,
  onRunStarted,
}: {
  subject: RunDialogSubject | null;
  onClose: () => void;
  onRunStarted: RunDialogProps["onRunStarted"];
}) {
  // Escape belongs to the run name list while that list is open. The dialog's
  // own Escape handling listens on the document in the capture phase, so it
  // runs before the field can stop the key and has to be turned off instead.
  const [isNameListOpen, setIsNameListOpen] = useState(false);
  // The parameter fields report their lists the same way, by id.
  const [openLists, setOpenLists] = useState<ReadonlySet<string>>(new Set());
  const reportOpenList = useCallback(({ id, isOpen }: { id: string; isOpen: boolean }) => {
    setOpenLists((current) => withOpenList({ current, id, isOpen }));
  }, []);
  const form = useRunDialogForm(subject);
  const controller = useRunDialogSubmit({
    subject,
    target: form.target,
    runName: form.runName,
    runTargets: form.runTargets,
    scope: form.runScope,
    scopedScenarioIds: form.scopedScenarioIds,
    repeatCount: form.repeatCount,
    maxParallel: maxParallelOf(form.maxParallel),
    simulatorModel: form.simulatorModel,
    judgeModel: form.judgeModel,
    traceWait: judgeTraceWaitMsOf(form.traceWait),
    note: form.note,
    runParameters: form.runParameters,
    storableRunParameters: form.storableRunParameters,
    storableSecretNames: form.storableSecretNames,
    evaluators: form.extras,
    onRunStarted,
    onClose,
    setInlineError: form.setInlineError,
    setParameterError: form.setParameterError,
    setMissingProvider: form.setMissingProvider,
  });

  // An evaluator whose required input reads nothing holds the run: Run opens
  // its editor instead, so the fix is one click away and nothing is queued
  // that the server would refuse.
  const offender = form.offender;
  // One scenario has no stored target to fall back on, so Run without one is
  // answered here, once tried, rather than by a refusal from the server.
  const [hasTriedWithoutTarget, setHasTriedWithoutTarget] = useState(false);
  const isTargetMissing = subject?.kind === "case" && form.runTargets.length === 0;
  const onRun = () => {
    if (offender) return form.openOffender();
    // The refused input says why under itself; the section is open while it does.
    if (judgeTraceWaitProblemOf(form.traceWait)) return form.setShowModels(true);
    // The field says why under itself; nothing is queued with a limit it cannot read.
    if (maxParallelError(form.maxParallel)) return;
    if (isTargetMissing) return setHasTriedWithoutTarget(true);
    void controller.run();
  };

  return {
    isNameListOpen,
    setIsNameListOpen,
    openLists,
    reportOpenList,
    form,
    controller,
    offender,
    onRun,
    isTargetMissingShown: hasTriedWithoutTarget && isTargetMissing,
  };
}

function RunDialogContent({
  subject,
  onClose,
  isNameListOpen,
  setIsNameListOpen,
  openLists,
  reportOpenList,
  form,
  controller,
  offender,
  onRun,
  isTargetMissingShown,
}: {
  subject: RunDialogSubject;
  onClose: () => void;
} & ReturnType<typeof useRunDialogState>) {
  // The panel opens in place of the fields; leaving the call returns to the dialog.
  const [isCalling, setIsCalling] = useState(false);
  const voiceAgentsEnabled = useVoiceAgentsEnabled();
  const voiceCall = voiceAgentsEnabled ? voiceCallTargetOf({ form, subject }) : null;

  const showsCall = isCalling && voiceCall;

  return (
    // Portal clicks must not reach a clickable ancestor (a table row).
    <chakra.div display="contents" onClick={(event) => event.stopPropagation()}>
      <Dialog
        open={!!subject}
        onClose={onClose}
        title={dialogTitle(subject)}
        size="detail"
        placement="center"
        ground="panel"
        body="flush"
        bodyScroll="content"
        footerDivider
        busy={controller.isBusy}
        closeOnEscape={!isNameListOpen && openLists.size === 0}
        // The evaluator list and the evaluator editor open as drawers over the
        // dialog; a click inside them must not read as a click outside it.
        closeOnInteractOutside={!form.isEvaluatorFlowOpen}
        data-testid={subject.kind === "case" ? "run-case-dialog" : "run-dialog"}
        footerContent={
          showsCall ? null : (
            <RunDialogFooter
              controller={controller}
              isRunBlocked={isRunBlocked({ form, controller })}
              blockedReason={
                isTargetMissingShown
                  ? "Choose an agent or prompt to test."
                  : runBlockedReason({ subject, form, controller })
              }
              warning={offender ? RUN_MISSING_MAPPINGS_TOOLTIP : null}
              onRun={onRun}
              {...(voiceCall ? { onCallItMyself: () => setIsCalling(true) } : {})}
              caseCount={form.caseCount}
              targetCount={form.runTargets.length}
              onClose={onClose}
            />
          )
        }
      >
        {showsCall ? (
          <RunDialogCallBody voiceCall={voiceCall} onBack={() => setIsCalling(false)} />
        ) : (
          <Box paddingX={5} paddingY={4} maxHeight="58vh" overflowY="auto">
            <OpenListContext.Provider value={reportOpenList}>
              <RunDialogFields
                form={form}
                isBusy={controller.isBusy}
                onNameListOpenChange={setIsNameListOpen}
              />
            </OpenListContext.Provider>
          </Box>
        )}
      </Dialog>
    </chakra.div>
  );
}

function OpenRunDialog({
  subject,
  onClose,
  onRunStarted,
}: Omit<RunDialogProps, "subject"> & { subject: RunDialogSubject }) {
  const state = useRunDialogState({ subject, onClose, onRunStarted });
  return <RunDialogContent subject={subject} onClose={onClose} {...state} />;
}

/** Keyed on the subject: the form opens on what its subject holds, and never resets. */
export function RunDialog({ subject, onClose, onRunStarted }: RunDialogProps) {
  if (!subject) return null;
  return (
    <OpenRunDialog
      key={subjectKeyOf(subject)}
      subject={subject}
      onClose={onClose}
      onRunStarted={onRunStarted}
    />
  );
}

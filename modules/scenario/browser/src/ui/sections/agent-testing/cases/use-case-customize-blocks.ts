/**
 * The optional blocks of the scenario dialog: parameters, turn limits,
 * model overrides, caller voice — offered as chips; a chip opens its
 * block, its x clears it. A stored scenario opens whichever blocks it uses.
 * @see specs/features/agent-testing/cases-table.feature
 */

import { useCallback, useEffect, useState } from "react";

import { useVoiceAgentsEnabled } from "../../../../behavior/use-voice-agents-enabled.ts";
import {
  EMPTY_JUDGE_TRACE_WAIT_INPUT,
  hasJudgeTraceWait,
} from "../../../../model/judge-trace-wait.ts";
import type { CustomizeChip } from "../../../elements/agent-testing/shared/customize-chips.tsx";
import type { CaseDraft } from "./use-case-editor.ts";

/** Which of the optional blocks are open. */
type OpenBlocks = {
  parameters: boolean;
  turns: boolean;
  models: boolean;
  callerVoice: boolean;
};

const NONE_OPEN: OpenBlocks = {
  parameters: false,
  turns: false,
  models: false,
  callerVoice: false,
};

/** The blocks a draft already needs, so editing a scenario opens them. */
function blocksOf(draft: CaseDraft): OpenBlocks {
  return {
    parameters: draft.parameters.length > 0,
    turns: draft.maxTurns !== null || draft.minTurns !== null,
    models:
      draft.simulatorModel !== null ||
      draft.judgeModel !== null ||
      hasJudgeTraceWait(draft.traceWait),
    callerVoice: draft.callerVoice !== null,
  };
}

export type CaseCustomizeBlocks = {
  showParameters: boolean;
  showTurns: boolean;
  showModels: boolean;
  showCallerVoice: boolean;
  removeParameters: () => void;
  removeTurns: () => void;
  removeModels: () => void;
  removeCallerVoice: () => void;
  /** The blocks that are not open yet, in the order they are offered. */
  chips: CustomizeChip[];
};

export function useCaseCustomizeBlocks({
  seedCount,
  draft,
  setDraft,
  hasInlineParameters,
}: {
  /** Rises every time the draft is seeded, which is when the blocks follow it. */
  seedCount: number;
  draft: CaseDraft;
  setDraft: (update: Partial<CaseDraft>) => void;
  /** True while the situation declares a parameter inline, which keeps the parameters open. */
  hasInlineParameters: boolean;
}): CaseCustomizeBlocks {
  const [open, setOpen] = useState<OpenBlocks>(NONE_OPEN);
  const voiceAgentsEnabled = useVoiceAgentsEnabled();

  useEffect(() => {
    setOpen(blocksOf(draft));
    // The blocks follow the draft the dialog was seeded with, not every
    // keystroke after it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedCount]);

  // A situation that declares a parameter opens the block for good, so text
  // typed in the line never hides when the declaration is deleted.
  useEffect(() => {
    if (!hasInlineParameters) return;
    setOpen((current) => (current.parameters ? current : { ...current, parameters: true }));
  }, [hasInlineParameters]);

  const removeParameters = useCallback(() => {
    setOpen((current) => ({ ...current, parameters: false }));
    setDraft({ parameters: [], parametersJson: null });
  }, [setDraft]);

  const removeTurns = useCallback(() => {
    setOpen((current) => ({ ...current, turns: false }));
    setDraft({ maxTurns: null, minTurns: null });
  }, [setDraft]);

  const removeModels = useCallback(() => {
    setOpen((current) => ({ ...current, models: false }));
    setDraft({
      simulatorModel: null,
      judgeModel: null,
      traceWait: EMPTY_JUDGE_TRACE_WAIT_INPUT,
    });
  }, [setDraft]);

  const removeCallerVoice = useCallback(() => {
    setOpen((current) => ({ ...current, callerVoice: false }));
    setDraft({ callerVoice: null });
  }, [setDraft]);

  const showParameters = open.parameters || hasInlineParameters;
  const chips: CustomizeChip[] = [];
  if (!showParameters) {
    chips.push({
      key: "case-parameters",
      label: "Add parameters",
      onAdd: () => setOpen((current) => ({ ...current, parameters: true })),
    });
  }
  if (!open.turns) {
    chips.push({
      key: "case-turns",
      label: "Define min and max turns",
      onAdd: () => setOpen((current) => ({ ...current, turns: true })),
    });
  }
  if (!open.models) {
    chips.push({
      key: "case-models",
      label: "Override models",
      onAdd: () => setOpen((current) => ({ ...current, models: true })),
    });
  }
  if (!open.callerVoice && voiceAgentsEnabled) {
    chips.push({
      key: "case-caller-voice",
      label: "Caller voice",
      onAdd: () => setOpen((current) => ({ ...current, callerVoice: true })),
    });
  }

  return {
    showParameters,
    showTurns: open.turns,
    showModels: open.models,
    showCallerVoice: open.callerVoice && voiceAgentsEnabled,
    removeParameters,
    removeTurns,
    removeModels,
    removeCallerVoice,
    chips,
  };
}

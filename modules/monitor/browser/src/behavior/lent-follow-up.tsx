/** What peers lend the online evaluation editor and its delete prompt (ARCHITECTURE.md §10.1). */

import { useLentAll } from "@langwatch/browser-host/lent";
import {
  OnlineEvaluationDeleteNoteToken,
  OnlineEvaluationFollowUpActionsToken,
  OnlineEvaluationReplicateNoteToken,
  type OnlineEvaluationDeleteNoteProps,
  type OnlineEvaluationFollowUpActionsProps,
  type OnlineEvaluationReplicateNoteProps,
  type OnlineEvaluationSavedHandler,
} from "@langwatch/monitor-client";
import { Suspense, useRef, useState, type ReactNode } from "react";

/** Whether a peer lends the follow-up actions row. */
export function useHasLentFollowUpActions(): boolean {
  return useLentAll(OnlineEvaluationFollowUpActionsToken).length > 0;
}

/** The follow-up actions row as its lenders draw it; nothing while none lends it. */
export function LentFollowUpActions(props: OnlineEvaluationFollowUpActionsProps): ReactNode {
  return useLentAll(OnlineEvaluationFollowUpActionsToken).map(({ owner, Component }) => (
    <Suspense key={owner} fallback={null}>
      <Component {...props} />
    </Suspense>
  ));
}

/** The delete prompt's notes from every lender. */
export function LentDeleteNote(props: OnlineEvaluationDeleteNoteProps): ReactNode {
  return useLentAll(OnlineEvaluationDeleteNoteToken).map(({ owner, Component }) => (
    <Suspense key={owner} fallback={null}>
      <Component {...props} />
    </Suspense>
  ));
}

/** The replicate prompt's notes from every lender. */
export function LentReplicateNote(props: OnlineEvaluationReplicateNoteProps): ReactNode {
  return useLentAll(OnlineEvaluationReplicateNoteToken).map(({ owner, Component }) => (
    <Suspense key={owner} fallback={null}>
      <Component {...props} />
    </Suspense>
  ));
}

/** Holds the save a lent row registers, and runs it once the evaluation itself saved. */
export function useFollowUpSave() {
  const registered = useRef<OnlineEvaluationSavedHandler | undefined>(undefined);
  const [isBlocked, setIsBlocked] = useState(false);
  return {
    register: (save: OnlineEvaluationSavedHandler | undefined) => {
      registered.current = save;
    },
    /** Whether a ticked follow-up action misses its destination, so the evaluation cannot save. */
    isBlocked,
    setBlocked: setIsBlocked,
    /** Undefined when it saved or there was nothing to save; the error when it failed. */
    run: async (saved: { monitorId: string; name: string }): Promise<unknown> => {
      try {
        await registered.current?.(saved);
        return undefined;
      } catch (error) {
        return error ?? new Error("follow-up save failed");
      }
    },
  };
}

/**
 * Edit with Langy on one statement: what it was before Langy changed it, what is lit since, and
 * the tab that shows it. An edit by the member ends it, leaving the statement as they wrote it. It
 * is held next to the statement, so it outlives the section that draws it.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import { useEffect, useRef, useState } from "react";

import {
  litLinesOf,
  litPartsOf,
  NOTHING_LIT,
  removedPartsOf,
  saysInWords,
  type LitParts,
  type RemovedParts,
} from "../model/online-evaluation-langy-edit.ts";
import type { QueryParts } from "../model/online-evaluation-query-words.ts";
import { useLangyRequest, type LangyRequest } from "./use-langy-request.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** Langy's statement, and what Undo brings back. */
type AppliedEdit = Readonly<{
  before: Readonly<{
    statement: string;
    sent: string;
    parts: QueryParts;
    /** Whether the parts were read from this very statement, not from one before it. */
    isRead: boolean;
    isBeyondWords: boolean;
    tab: string;
  }>;
  after: string;
  /** Whether the Query tab may open for it: once, and not once the member picked a tab. */
  mayOpenQuery: boolean;
  /** The last save there was then, which cannot have written it. */
  savedRevision: string | undefined;
}>;

/** The statement a page that stays open last saved, and when. */
export type SavedStatement = Readonly<{ query: string; revision: string }>;

export type LangyEdit = Readonly<{
  tab: string;
  setTab: (tab: string) => void;
  /** Whether the words hold less than the statement says; one Undo brought back is as it was. */
  isBeyondWords: boolean;
  /** Where the row under the statement stands: its button, the request, or Keep and Undo. */
  stage: "idle" | "asking" | "changed";
  /** Moves the focus to what the member's own press opened or brought back, once. */
  takeFocus: (element: HTMLElement | null) => void;
  request: LangyRequest;
  litParts: LitParts;
  litLines: readonly number[];
  /** What Langy took out, when the sentence has nothing new to light. */
  removed: RemovedParts | undefined;
  open: () => void;
  close: () => void;
  keep: () => void;
  undo: () => void;
}>;

const NO_LINES: readonly number[] = [];

/** What Langy changed; until its statement parses, the parts are still the ones before it. */
function changedPartsOf({
  what,
  applied,
}: {
  what: WhatToEvaluate;
  applied: AppliedEdit | undefined;
}): LitParts {
  return applied ? litPartsOf({ before: applied.before.parts, after: what.parts }) : NOTHING_LIT;
}

/** Whether the sentence cannot say what Langy changed. */
function isBeyondSentence({
  what,
  changedParts,
}: {
  what: WhatToEvaluate;
  changedParts: LitParts;
}): boolean {
  if (what.isBeyondWords) return true;
  return what.isEditableInWords && !saysInWords({ parts: what.parts, lit: changedParts });
}

/** Whether the member typed over Langy's statement or saved it: either way it is theirs now. */
function hasEnded({
  applied,
  what,
  saved,
}: {
  applied: AppliedEdit;
  what: WhatToEvaluate;
  saved: SavedStatement | undefined;
}): boolean {
  if (applied.after !== what.statement) return true;
  const isSavedSince = saved !== undefined && saved.revision !== applied.savedRevision;
  return isSavedSince && saved.query === what.sentStatement.trim();
}

/** What is lit in the sentence and the Query tab, and what went when the sentence lights none. */
function shownChangeOf({
  what,
  applied,
  litParts,
}: {
  what: WhatToEvaluate;
  applied: AppliedEdit | undefined;
  litParts: LitParts;
}): Pick<LangyEdit, "litParts" | "litLines" | "removed"> {
  if (!applied) return { litParts, litLines: NO_LINES, removed: undefined };
  const { before, after } = applied;
  const litLines = litLinesOf({ before: [before.statement, before.sent], after });
  if (!what.isConfirmed || litParts.conditions.size > 0 || litParts.variables.size > 0) {
    return { litParts, litLines, removed: undefined };
  }
  const removed = removedPartsOf({
    before: { statement: before.statement, parts: before.isRead ? before.parts : undefined },
    after: { statement: after, parts: what.parts },
  });
  // A line that went beside one that is lit is only that line rewritten.
  const isRewritten = litLines.length > 0 && removed?.conditions.length === 0;
  return { litParts, litLines, removed: isRewritten ? undefined : removed };
}

/** Whether the words hold less than the statement says, one Undo just brought back included. */
function isBeyondWordsOf({
  what,
  undone,
}: {
  what: WhatToEvaluate;
  undone: AppliedEdit["before"] | undefined;
}): boolean {
  // Until it parses again, a statement brought back would be read by what Langy's held.
  const isBroughtBack = undone?.statement === what.statement && !what.isConfirmed;
  return isBroughtBack ? undone.isBeyondWords : what.isBeyondWords;
}

/** Focus for the next control to show, given once, so the keyboard goes on where a press led. */
function useFocusOnNext() {
  const isDue = useRef(false);
  const shown = useRef<HTMLElement>(null);
  return {
    focusShown: () => shown.current?.focus(),
    /** Asked only while the focus is on the control that goes, so no other field loses it. */
    askFocusFromShown: () => {
      const element = shown.current;
      isDue.current = element !== null && element === element.ownerDocument.activeElement;
    },
    askFocus: () => {
      isDue.current = true;
    },
    takeFocus: (element: HTMLElement | null) => {
      shown.current = element;
      if (!element || !isDue.current) return;
      isDue.current = false;
      element.focus();
    },
  };
}

export function useLangyEdit({
  what,
  firstTab,
  saved,
}: {
  what: WhatToEvaluate;
  firstTab: string;
  /** What this page last saved of the statement; absent while it saved none. */
  saved?: SavedStatement | undefined;
}): LangyEdit {
  const [pickedTab, setPickedTab] = useState(firstTab);
  const [isAsking, setIsAsking] = useState(false);
  const [applied, setApplied] = useState<AppliedEdit>();
  const [undone, setUndone] = useState<AppliedEdit["before"]>();
  const { askFocus, askFocusFromShown, focusShown, takeFocus } = useFocusOnNext();

  // Dropped, not hidden: the same text typed back is the member's own.
  if (applied && hasEnded({ applied, what, saved })) setApplied(undefined);

  const changedParts = changedPartsOf({ what, applied });
  const mustOpenQuery =
    applied?.mayOpenQuery === true && what.isConfirmed && isBeyondSentence({ what, changedParts });
  const tab = mustOpenQuery ? "query" : pickedTab;
  const setTab = (next: string) => {
    setPickedTab(next);
    if (applied) setApplied({ ...applied, mayOpenQuery: false });
  };
  // Held as picked, so the tab stays once Langy's change ends.
  useEffect(() => {
    if (mustOpenQuery) setTab("query");
  });

  const request = useLangyRequest({
    what,
    onRewritten: (statement) => {
      const before = {
        statement: what.statement,
        sent: what.sentStatement,
        parts: what.parts,
        isRead: what.isConfirmed || what.isEditableInWords,
        isBeyondWords: what.isBeyondWords,
        tab,
      };
      setApplied({
        before,
        after: statement,
        mayOpenQuery: true,
        savedRevision: saved?.revision,
      });
      setIsAsking(false);
      askFocusFromShown();
      what.writeStatement(statement);
    },
  });
  const setAsking = (next: boolean) => {
    request.clear();
    setIsAsking(next);
    askFocus();
  };
  const end = (nextTab: string) => {
    setPickedTab(nextTab);
    setApplied(undefined);
    askFocus();
  };

  const idleStage = isAsking ? "asking" : "idle";
  return {
    tab,
    isBeyondWords: isBeyondWordsOf({ what, undone }),
    setTab,
    stage: applied ? "changed" : idleStage,
    takeFocus,
    request: {
      ...request,
      ask: (project) => {
        // The pressed button is disabled while Langy reads, which would drop the focus.
        focusShown();
        request.ask(project);
      },
    },
    ...shownChangeOf({ what, applied, litParts: changedParts }),
    open: () => setAsking(true),
    close: () => setAsking(false),
    keep: () => end(tab),
    undo: () => {
      if (!applied) return;
      what.writeStatement(applied.before.statement);
      setUndone(applied.before);
      end(applied.before.tab);
    },
  };
}

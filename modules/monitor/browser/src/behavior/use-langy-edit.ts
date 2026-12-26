/**
 * Edit with Langy on one statement: what it was before Langy changed it, what is lit since, and
 * the tab that shows it. An edit by the member ends it, leaving the statement as they wrote it.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import { useState } from "react";

import {
  litLinesOf,
  litPartsOf,
  NOTHING_LIT,
  saysInWords,
  type LitParts,
} from "../model/online-evaluation-langy-edit.ts";
import type { QueryParts } from "../model/online-evaluation-query-words.ts";
import { monitorApi } from "./monitor-api.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** Langy's statement, and what Undo brings back. */
type AppliedEdit = Readonly<{
  before: Readonly<{
    statement: string;
    sent: string;
    parts: QueryParts;
    isBeyondWords: boolean;
    tab: string;
  }>;
  after: string;
  /** Whether the Query tab may open for it: not once the member picked a tab. */
  mayOpenQuery: boolean;
  /** The last save there was then; a later one keeps the change. */
  savedRevision: string | undefined;
}>;

export type LangyEdit = Readonly<{
  tab: string;
  setTab: (tab: string) => void;
  /** Whether the words hold less than the statement says; one Undo brought back is as it was. */
  isBeyondWords: boolean;
  /** Where the row under the statement stands: its button, the request, or Keep and Undo. */
  stage: "idle" | "asking" | "changed";
  /** Whether Keep, Undo or close just ended it, so its button takes the focus back. */
  isReturning: boolean;
  litParts: LitParts;
  litLines: readonly number[];
  open: () => void;
  close: () => void;
  apply: (statement: string) => void;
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

export function useLangyEdit({
  what,
  firstTab,
  savedRevision,
}: {
  what: WhatToEvaluate;
  firstTab: string;
  /** When the statement was last saved from this page; absent while it was not. */
  savedRevision?: string | undefined;
}): LangyEdit {
  const [pickedTab, setPickedTab] = useState(firstTab);
  const [isAsking, setIsAsking] = useState(false);
  const [isReturning, setIsReturning] = useState(false);
  const [applied, setApplied] = useState<AppliedEdit>();
  const [undone, setUndone] = useState<AppliedEdit["before"]>();

  const current = applied?.after === what.statement ? applied : undefined;
  const shown = current?.savedRevision === savedRevision ? current : undefined;
  const changedParts = changedPartsOf({ what, applied: current });
  const mustOpenQuery = current?.mayOpenQuery && isBeyondSentence({ what, changedParts });
  const tab = mustOpenQuery ? "query" : pickedTab;

  const end = (nextTab: string) => {
    setPickedTab(nextTab);
    setApplied(undefined);
    setIsReturning(true);
  };

  const idleStage = isAsking ? "asking" : "idle";
  return {
    tab,
    // Until it parses again, a statement brought back would be read by what Langy's held.
    isBeyondWords:
      undone?.statement === what.statement && !what.isConfirmed
        ? undone.isBeyondWords
        : what.isBeyondWords,
    setTab: (next) => {
      setPickedTab(next);
      if (applied) setApplied({ ...applied, mayOpenQuery: false });
    },
    stage: shown ? "changed" : idleStage,
    isReturning,
    litParts: shown ? changedParts : NOTHING_LIT,
    litLines: shown
      ? litLinesOf({ before: [shown.before.statement, shown.before.sent], after: shown.after })
      : NO_LINES,
    open: () => {
      setIsAsking(true);
      setIsReturning(false);
    },
    close: () => {
      setIsAsking(false);
      setIsReturning(true);
    },
    apply: (statement) => {
      const before = {
        statement: what.statement,
        sent: what.sentStatement,
        parts: what.parts,
        isBeyondWords: what.isBeyondWords,
        tab,
      };
      setApplied({ before, after: statement, mayOpenQuery: true, savedRevision });
      setIsAsking(false);
      what.writeStatement(statement);
    },
    keep: () => end(tab),
    undo: () => {
      if (!shown) return;
      what.writeStatement(shown.before.statement);
      setUndone(shown.before);
      end(shown.before.tab);
    },
  };
}

/** Asks Langy to change a statement; nothing is saved. */
export function useRewriteQuery() {
  return monitorApi.monitors.rewriteQuery.useMutation();
}

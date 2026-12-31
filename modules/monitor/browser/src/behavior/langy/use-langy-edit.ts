/**
 * What Langy changed in What to evaluate, from the row under the query or from its panel: what is
 * lit, the tab that shows it, Keep and Undo. The draft holds what each field was before; an edit
 * by the member ends it, leaving the query as they wrote it.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import {
  type DraftField,
  editAsLangy,
  keepLangyChanges,
  type LangyChange,
  langyQueryChangesOf,
  undoLangyQuery,
  type WordsBefore,
  writeQuery,
} from "@langwatch/monitor-contract/draft";
import { useEffect, useRef, useState } from "react";

import {
  litLinesOf,
  litPartsOf,
  NOTHING_LIT,
  removedPartsOf,
  saysInWords,
  type LitParts,
  type RemovedParts,
} from "../../model/online-evaluation-langy-edit.ts";
import type { HeldQuery } from "../open-drafts.store.ts";
import type { WhatToEvaluate } from "../use-what-to-evaluate.ts";
import { useLangyRequest, type LangyRequest } from "./use-langy-request.ts";

/** The fields What to evaluate shows, kept and undone together. */
const WHAT_FIELDS: readonly DraftField[] = ["level", "query", "endRule", "schedule"];

type StatementBefore = WordsBefore & Readonly<{ statement: string }>;

/** What this page did about Langy's change, which the draft does not hold. */
type SeenChange = Readonly<{
  at: number;
  /** The tab open before the first of Langy's changes nobody kept, which Undo goes back to. */
  tabBefore: string;
  /** The last write that changed the query. */
  queryAt: number | undefined;
  /** Whether the Query tab may open for that write: once, and not once the member picked a tab. */
  mayOpenQuery: boolean;
  /** The last save there was then, which cannot have written it. */
  savedRevision: string | undefined;
}>;

/** What Langy changed, the query first: the row says it and Undo takes all of it back. */
export type LangyWhatField = "query" | "level" | "endRule" | "schedule";

/** The statement a page that stays open last saved, and when. */
export type SavedStatement = Readonly<{ query: string; revision: string }>;

export type LangyEdit = Readonly<{
  tab: string;
  setTab: (tab: string) => void;
  /** Whether the words hold less than the statement says; one Undo brought back is as it was. */
  isBeyondWords: boolean;
  /** Where the row under the statement stands: its button, the request, or Keep and Undo. */
  stage: "idle" | "asking" | "changed";
  /** What Langy changed, where the row says so. */
  changed: LangyWhatField | undefined;
  /** Moves the focus to what the member's own press opened or brought back, once. */
  takeFocus: (element: HTMLElement | null) => void;
  request: LangyRequest;
  litParts: LitParts;
  litLines: readonly number[];
  /** What Langy took out, when the sentence has nothing new to light. */
  removed: RemovedParts | undefined;
  open: () => void;
  /** Opens the request on the Query tab with this already written in it. */
  openWith: (request: string) => void;
  close: () => void;
  keep: () => void;
  undo: () => void;
}>;

const NO_LINES: readonly number[] = [];

/** What Langy changed; until its statement parses, the parts are still the ones before it. */
function changedPartsOf({
  what,
  before,
}: {
  what: WhatToEvaluate;
  before: StatementBefore | undefined;
}): LitParts {
  return before ? litPartsOf({ before: before.parts, after: what.parts }) : NOTHING_LIT;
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

/** Whether a page that stays open saved Langy's statement: it is the member's from then on. */
function isSavedSince({
  seen,
  what,
  saved,
}: {
  seen: SeenChange | undefined;
  what: WhatToEvaluate;
  saved: SavedStatement | undefined;
}): boolean {
  if (!seen || !saved || saved.revision === seen.savedRevision) return false;
  return saved.query === what.sentStatement.trim();
}

/** What the words show of the query now, which Langy's change is drawn from later. */
export function wordsBeforeOf(what: WhatToEvaluate): WordsBefore {
  return {
    sent: what.sentStatement,
    parts: what.parts,
    isRead: what.isConfirmed || what.isEditableInWords,
    isBeyondWords: what.isBeyondWords,
  };
}

function statementBeforeOf(change: LangyChange | undefined): StatementBefore | undefined {
  if (!change?.words) return undefined;
  return { statement: change.from.what.query, ...change.words };
}

/** Whether the Query tab may open for the last write: anew when that one changed the query. */
function mayOpenQueryFor({
  seen,
  queryAt,
}: {
  seen: SeenChange | undefined;
  queryAt: number | undefined;
}): boolean {
  if (!seen || seen.queryAt !== queryAt) return true;
  return seen.mayOpenQuery;
}

/** What Langy changed and Undo can take back, and the last of its writes. */
function changeOf(draft: HeldQuery["draft"]) {
  const changes = langyQueryChangesOf(draft);
  const fields: readonly LangyWhatField[] = ["query", "level", "endRule", "schedule"];
  const changed = fields.filter((field) => changes[field] !== undefined);
  const at = Math.max(0, ...changed.map((field) => changes[field]?.at ?? 0));
  const { query } = changes;
  return { changed: changed[0], at, queryAt: query?.at, before: statementBeforeOf(query) };
}

/** What is lit in the sentence and the Query tab, and what went when the sentence lights none. */
function shownChangeOf({
  what,
  before,
  litParts,
}: {
  what: WhatToEvaluate;
  before: StatementBefore | undefined;
  litParts: LitParts;
}): Pick<LangyEdit, "litParts" | "litLines" | "removed"> {
  if (!before) return { litParts, litLines: NO_LINES, removed: undefined };
  const after = what.statement;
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
  undone: StatementBefore | undefined;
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
    dropFocus: () => {
      isDue.current = false;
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
  held,
  firstTab,
  saved,
}: {
  what: WhatToEvaluate;
  /** The draft `what` is read from. */
  held: HeldQuery;
  firstTab: string;
  /** What this page last saved of the statement; absent while it saved none. */
  saved?: SavedStatement | undefined;
}): LangyEdit {
  const [pickedTab, setPickedTab] = useState(firstTab);
  const [isAsking, setIsAsking] = useState(false);
  const [seen, setSeen] = useState<SeenChange>();
  const [undone, setUndone] = useState<StatementBefore>();
  const { askFocus, askFocusFromShown, dropFocus, focusShown, takeFocus } = useFocusOnNext();

  const { at, queryAt, before, changed } = changeOf(held.draft);
  if (changed === undefined && seen) setSeen(undefined);
  if (changed !== undefined && seen?.at !== at) {
    setSeen({
      at,
      tabBefore: seen?.tabBefore ?? pickedTab,
      queryAt,
      mayOpenQuery: mayOpenQueryFor({ seen, queryAt }),
      savedRevision: saved?.revision,
    });
  }
  const keepWhat = () => held.edit((draft) => keepLangyChanges({ draft, fields: WHAT_FIELDS }));
  const isTheirs = isSavedSince({ seen, what, saved });
  useEffect(() => {
    if (isTheirs) keepWhat();
  });

  const changedParts = changedPartsOf({ what, before });
  const mustOpenQuery =
    before !== undefined &&
    seen?.mayOpenQuery === true &&
    what.isConfirmed &&
    isBeyondSentence({ what, changedParts });
  const tab = mustOpenQuery ? "query" : pickedTab;
  const setTab = (next: string) => {
    setPickedTab(next);
    if (seen) setSeen({ ...seen, mayOpenQuery: false });
  };
  // Held as picked, so the tab stays once Langy's change ends.
  useEffect(() => {
    if (mustOpenQuery) setTab("query");
  });

  const request = useLangyRequest({
    what,
    onRewritten: (statement) => {
      setIsAsking(false);
      askFocusFromShown();
      const words = wordsBeforeOf(what);
      held.edit((draft) =>
        editAsLangy({ draft, words, to: (now) => writeQuery({ draft: now, query: statement }) }),
      );
    },
  });
  const setAsking = (next: boolean) => {
    request.clear();
    setIsAsking(next);
    askFocus();
  };
  const end = (nextTab: string) => {
    setPickedTab(nextTab);
    askFocus();
  };

  const idleStage = isAsking ? "asking" : "idle";
  return {
    tab,
    isBeyondWords: isBeyondWordsOf({ what, undone }),
    setTab: (next) => {
      // The button under the query takes no focus on a later visit to its tab.
      dropFocus();
      setTab(next);
    },
    stage: changed ? "changed" : idleStage,
    changed,
    takeFocus,
    request: {
      ...request,
      ask: (project) => {
        // The pressed button is disabled while Langy reads, which would drop the focus.
        focusShown();
        request.ask(project);
      },
    },
    ...shownChangeOf({ what, before, litParts: changedParts }),
    open: () => setAsking(true),
    openWith: (text) => {
      keepWhat();
      setTab("query");
      setAsking(true);
      request.write(text);
    },
    close: () => setAsking(false),
    keep: () => {
      keepWhat();
      end(tab);
    },
    undo: () => {
      held.edit((draft) => undoLangyQuery({ draft, fields: WHAT_FIELDS }));
      setUndone(before);
      end(seen?.tabBefore ?? tab);
    },
  };
}
